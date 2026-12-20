import { agentPlanSchema, type AgentPlan } from './build-plan';
import * as chatParts from '~/lib/common/messages/conversation';
import { policyFor } from '~/lib/common/tools/projectMcp.tools';

type AnyMessage = chatParts.AnyMessage;

/*
 * The build loop's ledger. Everything here is derived from the conversation
 * alone (the tool parts the browser sends back), so the server, the chat
 * screen and the automatic continuation all reach the same verdict about a
 * build: is it planned, edited, running, checked, finished, blocked?
 *
 * Positions: each tool part after the person's request gets the next number.
 * "Happened after" comparisons between plan, edits, failures, runs and checks
 * use these numbers.
 */

/*
 * A whole app from a one-line request (screens, server, data, sign-in, checks)
 * needs roughly 60-100 model steps. The cap is there to stop a runaway loop,
 * not to ration normal work.
 */
export const MAX_AGENT_STEPS = 140;

/*
 * Flag on the hidden user message the browser sends when a build stopped
 * before it was finished (step cap, or the model ended its turn mid-build).
 * It continues the same request: plan and evidence carry over, and the step
 * budget starts again.
 */
export const AUTO_CONTINUE_FLAG = 'auto-continue';

export function isAutoContinueMessage(message: AnyMessage | undefined): boolean {
  return message?.role === 'user' && chatParts.getMessageFlags(message).includes(AUTO_CONTINUE_FLAG);
}

/** Index of the person's own latest request (automatic continuations skipped), or -1. */
export function taskAnchorIndex(messages: AnyMessage[]): number {
  return messages.findLastIndex((message) => message.role === 'user' && !isAutoContinueMessage(message));
}

/** Tools that run on the server (plan, completion, loading a team skill); the browser never answers them. */
const SERVER_TOOLS = new Set(['build_plan', 'build_finish', 'use_skill']);

export const isServerAgentTool = (name: string | undefined): boolean => !!name && SERVER_TOOLS.has(name);

/*
 * Only the person can block a build, by owing it something (an answer, a key,
 * an account); build_finish names it in needsFromPerson. A "blocked" report
 * without that is about the project, which the build fixes itself.
 */
export function isPersonBlocker(output: Record<string, unknown> | undefined): boolean {
  const owed = output?.needsFromPerson;
  return output?.blocked === true && typeof owed === 'string' && owed.trim() !== '';
}

export type { AgentPlan } from './build-plan';

const isString = (value: unknown): value is string => typeof value === 'string';

export const isAgentPlan = (value: unknown): value is AgentPlan => agentPlanSchema.safeParse(value).success;

type ToolOutput = Record<string, unknown>;

/** Project tools that change files on disk. */
const COMMAND_RESULT_TOOLS = new Set(['workspace_run_command', 'workspace_get_process_output']);
const UNFINISHED_STATES = new Set(['input-streaming', 'input-available', 'approval-requested']);

const isProjectTool = (name: string) => Boolean(policyFor(name)) && policyFor(name)?.effect !== 'network';

/** A result that reports failure: an error flag, or a process that exited non-zero. */
function reportsFailure(output: ToolOutput): boolean {
  return output.isError === true || (typeof output.exitCode === 'number' && output.exitCode !== 0);
}

function exitedCleanly(output: ToolOutput): boolean {
  return output.status === 'exited' && output.exitCode === 0;
}

/** The running record of one request's tool activity. */
class BuildLedger {
  position = 0;
  plan: AgentPlan | undefined;
  planAt = -1;
  editAt = -1;
  failureAt = -1;
  commandFailureAt = -1;
  runAt = -1;
  passingCheckAt = -1;
  completedAt = -1;
  previewReady: boolean = false;
  denied = false;
  blocked = false;
  pendingProjectCalls = false;
  retryCreatePath: string | undefined;
  installingProcessId: string | undefined;
  devServerProcessId: string | undefined;
  readonly evidence: string[] = [];
  private readonly _startedAt = new Map<string, number>();

  /** An automatic continuation reopens the work: an earlier completion or blocker no longer ends it. */
  reopen(): void {
    this.completedAt = -1;
    this.blocked = false;
  }

  record(part: unknown, name: string): void {
    this.position += 1;

    const at = this.position;
    const phase = chatParts.getToolState(part);
    const output = chatParts.getToolOutput(part) as ToolOutput | undefined;
    const projectCall = isProjectTool(name);

    this.denied ||= phase === 'output-denied' || output?.denied === true;
    this.pendingProjectCalls ||= projectCall && phase !== undefined && UNFINISHED_STATES.has(phase);

    if (projectCall && phase === 'output-error') {
      this.failureAt = at;
    }

    // Only finished, successful-shaped results carry anything further to record.
    if (!output || phase !== 'output-available') {
      return;
    }

    if (name === 'build_finish' && isPersonBlocker(output)) {
      this.blocked = true;
    }

    const failed = reportsFailure(output);
    const isCommandResult = COMMAND_RESULT_TOOLS.has(name);
    const processId = isString(output.processId) ? output.processId : undefined;
    const purpose = isCommandResult ? this._purposeOf(part, name, output) : output.purpose;

    if (isCommandResult) {
      this._trackProcesses(output, purpose, processId);
    }

    if (name === 'workspace_stop_process' && output.stopped === true) {
      this._trackStop(output, processId);
    }

    this._trackRetryCreate(name, output, failed);

    if (failed) {
      if (isProjectTool(name)) {
        this.failureAt = at;
      }

      if (isCommandResult) {
        this.commandFailureAt = at;
      }

      return;
    }

    if (name === 'build_plan') {
      const parsed = agentPlanSchema.safeParse(output.plan);

      if (parsed.success) {
        this.plan = parsed.data;
        this.planAt = at;
      }
    } else if (name === 'build_finish' && output.completed === true) {
      this.completedAt = at;
    } else if (name === 'workspace_run_command' && processId) {
      this._startedAt.set(processId, at);
    }

    const changedSomething = output.written === true || output.patched === true || output.deleted === true;

    if (policyFor(name)?.effect === 'edit' && output.changed !== false && changedSomething) {
      this.editAt = at;
    }

    if (isCommandResult) {
      this._trackVerification(at, output, purpose, processId);
    }

    this._collectEvidence(part, name, output);
  }

  /** A command's purpose: from its result, else (for a fresh run) from what the model asked for. */
  private _purposeOf(part: unknown, name: string, output: ToolOutput): unknown {
    if (output.purpose !== undefined && output.purpose !== null) {
      return output.purpose;
    }

    if (name !== 'workspace_run_command') {
      return undefined;
    }

    return (chatParts.getToolInput(part) as ToolOutput | undefined)?.purpose;
  }

  private _trackProcesses(output: ToolOutput, purpose: unknown, processId: string | undefined): void {
    /** The id still worth tracking after this result: set while running, cleared once that process exits. */
    const follow = (tracked: string | undefined) => {
      if (!processId) {
        return tracked;
      }

      if (output.status === 'running') {
        return processId;
      }

      return output.status === 'exited' && tracked === processId ? undefined : tracked;
    };

    if (purpose === 'install') {
      this.installingProcessId = follow(this.installingProcessId);
    }

    if (output.status === 'waiting-for-install' && isString(output.installProcessId)) {
      this.installingProcessId = output.installProcessId;
    }

    this.previewReady = typeof output.previewReady === 'boolean' ? output.previewReady : this.previewReady;

    // The dev server the person watches while the app is being built.
    if (purpose === 'run') {
      this.devServerProcessId = follow(this.devServerProcessId);
    }
  }

  private _trackStop(output: ToolOutput, processId: string | undefined): void {
    if (processId === this.installingProcessId) {
      this.installingProcessId = undefined;
    }

    if (output.purpose === 'run') {
      this.previewReady = false;

      if (processId === this.devServerProcessId) {
        this.devServerProcessId = undefined;
      }
    }
  }

  /** A file whose first write failed validation must be created again before anything else. */
  private _trackRetryCreate(name: string, output: ToolOutput, failed: boolean): void {
    if (failed) {
      if (name === 'workspace_write_file' && isString(output.retryCreatePath)) {
        this.retryCreatePath = output.retryCreatePath;
      }

      return;
    }

    if (output.path === this.retryCreatePath && (name === 'workspace_read_file' || output.written === true)) {
      this.retryCreatePath = undefined;
    }
  }

  /*
   * A run counts when a process started after the latest edit exited cleanly.
   * A check counts when it also started after the latest plan and failure, and the app
   * itself was run or is showing in the preview.
   */
  private _trackVerification(at: number, output: ToolOutput, purpose: unknown, processId: string | undefined): void {
    const started = processId ? this._startedAt.get(processId) : undefined;

    if (started === undefined || started <= this.editAt || !exitedCleanly(output)) {
      return;
    }

    const appSeen = () => this.runAt > this.editAt || this.previewReady;

    switch (purpose) {
      case 'run':
        this.runAt = at;
        break;
      case 'test':
        this.passingCheckAt = started > Math.max(this.failureAt, this.planAt) && appSeen() ? at : this.passingCheckAt;
        break;
    }
  }

  /** Successful project results become evidence; a process still waiting or starting does not, unless its preview is up. */
  private _collectEvidence(part: unknown, name: string, output: ToolOutput): void {
    const callId = chatParts.getToolCallId(part);
    const stillStarting = output.status === 'running' && output.previewReady !== true;

    if (!callId || !isProjectTool(name) || stillStarting || output.status === 'waiting-for-install') {
      return;
    }

    this.evidence.push(callId);
  }
}

/** Both planners replay the same transcript. Only the main build renews its budget on continuation. */
export function replayBuildTurns(
  messages: AnyMessage[],
  anchor: number,
  observer: {
    tool(part: chatParts.AnyPart, name: string): void;
    renew?(): void;
  },
) {
  let steps = 0;

  for (let index = anchor + 1; index < messages.length; index++) {
    const turn = messages[index];

    if (turn.role === 'user' && observer.renew) {
      steps = 0;

      if (isAutoContinueMessage(turn)) {
        observer.renew();
      }
    }

    if (turn.role !== 'assistant') {
      continue;
    }

    let markers = 0;
    let usedTool = false;

    for (const part of chatParts.getMessageParts(turn) ?? []) {
      if (part?.type === 'step-start') {
        markers++;
      }

      const name = chatParts.getToolName(part);

      if (name) {
        usedTool = true;
        observer.tool(part, name);
      }
    }

    // Old messages grouped every tool call in a reply into one model step.
    steps += markers || Number(usedTool);
  }

  return steps;
}

export type AgentLoopStatus = 'inactive' | 'blocked' | 'ready' | 'limited' | 'pending';

export function getAgentLoopProgress(messages: AnyMessage[], enabled: boolean) {
  const anchor = taskAnchorIndex(messages);
  const ledger = new BuildLedger();

  const steps = replayBuildTurns(messages, anchor, {
    renew: () => ledger.reopen(),
    tool: (part, name) => ledger.record(part, name),
  });

  const { plan, editAt, failureAt, passingCheckAt, runAt, previewReady, pendingProjectCalls } = ledger;

  const tested = passingCheckAt > Math.max(ledger.planAt, editAt, failureAt);
  const ran = (runAt >= 0 && runAt > editAt) || previewReady;
  const settledAfter = Math.max(editAt, passingCheckAt);

  const completed =
    plan !== undefined &&
    ledger.completedAt > Math.max(ledger.planAt, editAt, failureAt) &&
    tested &&
    ran &&
    (!plan.requiresPreview || previewReady) &&
    !pendingProjectCalls;

  let status: AgentLoopStatus;

  if (!enabled || anchor < 0) {
    status = 'inactive';
  } else if (ledger.denied || ledger.blocked) {
    status = 'blocked';
  } else if (completed) {
    status = 'ready';
  } else if (steps >= MAX_AGENT_STEPS) {
    status = 'limited';
  } else {
    status = 'pending';
  }

  return {
    status,
    plan,
    edited: editAt >= 0,
    needsRepair: failureAt > settledAfter,
    needsCommandRepair: ledger.commandFailureAt > settledAfter,
    retryCreatePath: ledger.retryCreatePath,
    installingProcessId: ledger.installingProcessId,
    devServerStarted: ledger.devServerProcessId !== undefined || previewReady,
    ran,
    previewReady,
    tested,
    steps,
    evidence: ledger.evidence,
    pendingProjectCalls: pendingProjectCalls as boolean,
  };
}

export type AgentLoopProgress = ReturnType<typeof getAgentLoopProgress>;

/** The text of the person's latest request, with model and provider markers removed. */
export function taskRequestText(messages: AnyMessage[]): string {
  const anchor = taskAnchorIndex(messages);

  if (anchor < 0) {
    return '';
  }

  const markers = /\[(?:Model|Provider):[^\]]*\]/g;

  return chatParts.getMessageText(messages[anchor]).replaceAll(markers, '').trim();
}

const NEEDS_PASSING_CHECK =
  'Run a fitting check with purpose test and confirm exit code 0 once your latest edit or failure is behind it.';

export function getAgentCompletionProblems(progress: AgentLoopProgress) {
  const checks: Array<[boolean, string]> = [
    [progress.status === 'inactive', 'There is no active build task.'],
    [progress.pendingProjectCalls, 'Some project tools have not answered yet. Read their results first.'],
    [!progress.plan, 'There is no plan yet. Write one with build_plan, criteria included.'],
    [!progress.ran, 'Nothing has been run yet. Start the app or program and look at what it does.'],
    [Boolean(progress.plan?.requiresPreview) && !progress.previewReady, 'Confirm a running preview.'],
    [!progress.tested, NEEDS_PASSING_CHECK],
  ];

  return checks.filter(([applies]) => applies).map(([, problem]) => problem);
}

/*
 * A passing check, a running app and a ready preview only prove the latest
 * edit works. With the dev server started right after the plan, they are all
 * true almost at once, so this never tells the model to stop: it finishes when
 * every planned step is built.
 */
const FINISH_OR_CONTINUE =
  'If any planned step or unticked task in devr.md is not built yet, keep building it now: notes, the plan and a running starter are not the work. Only when every planned step is built, and a check has passed after your last edit, make build_finish the only call in its step and answer each criterion under the id the plan gave it. Devr collects the proof from your tool results, so leave out process ids, commands and evidence ids.';

const BLOCKED_GUIDANCE =
  'Make no more tool calls. Say what got in the way or was refused, and which criteria are still open. Do not present the work as done.';

const LIMITED_GUIDANCE = `The ${MAX_AGENT_STEPS}-step limit for this stretch of work was reached. Stop using tools. In one or two plain sentences, say what works now and what is still being built. Devr carries on with the rest by itself, so do not ask the person to type, reply or confirm anything to continue. Do not claim unchecked work.`;

const READY_GUIDANCE =
  'The completion gate accepted this task. Tell the person in plain words what they can do now, what you checked, and anything they must do themselves. Do not start unrelated work.';

const PLAN_FIRST_GUIDANCE =
  'Look around first if the request depends on what is already there: list the project and read the files it touches. As soon as you know enough, call build_plan: a short plan for this project, with criteria someone could see being met. The plan comes before any edit or command. You are not blocked: editing and command tools become available the moment you call build_plan, so never tell the person you cannot edit or run things; call build_plan instead.';

const BUILD_PRACTICE =
  'Follow the recorded plan. Build progressively: the dev server starts right after the plan and keeps running, then build the first real screen end to end (its data, its API route and its page, with its empty state) so it shows in the preview within the first few steps, then each next screen the same way, so the preview shows the app growing. Never import a file before it exists. Make independent tool calls together in one step. Never add made-up records to fill a screen; screens start empty with a friendly first step. As you finish each task in devr.md, tick it ("- [x]") straight away, not all at the end. Read what you still need before changing it, and change only the lines that have to change. Commands that start the app or program take purpose run; when a dev server is already up, UI edits show there without a restart. Commands that prove something take purpose test: pick the quickest one that covers the change and let it reach exit code 0. When it fails, read what it printed, fix the reason and run it again. A pass counts only for the code it ran on, so check again after later edits. End with build_finish, the only call in its step, answering each criterion under its id from the plan; Devr collects the proof from your tool results. Having a plan or a running process does not mean the work is finished. In a project without tests, use its typecheck, its linter, a small script that asserts the behavior, or a quick request to the running app, and say what that does not cover; never report a test that did not run. When nothing more can be done, use outcome blocked and name the exact reason.';

/** The single most useful next action for a planned, unfinished build. */
function nextRequiredAction(progress: AgentLoopProgress): string {
  const startDevServerFirst = Boolean(progress.plan?.requiresPreview) && !progress.devServerStarted;
  const installing = progress.installingProcessId;

  if (installing) {
    return startDevServerFirst && !progress.edited
      ? `Dependencies are still installing (processId ${JSON.stringify(installing)}). Start the dev server now with workspace_run_command and purpose "run" (it waits for the install), and write the first screen's files in the same step.`
      : `The dependency install is still running: check it with workspace_get_process_output and processId ${JSON.stringify(installing)} (it waits for the install to exit). The app and the checks need it to end with exit code 0.`;
  }

  if (progress.needsCommandRepair && !progress.retryCreatePath) {
    return 'A command failed. Read its output, find out whether the install ever completed, and fix the reason. Then start the dev server or the check again with workspace_run_command.';
  }

  if (progress.needsRepair) {
    return progress.retryCreatePath
      ? `Create ${JSON.stringify(progress.retryCreatePath)} with workspace_write_file again: its first write failed validation, so it was never saved. Send the path and the whole valid content with real line breaks. If it is long, split it into smaller complete files. Numbered patches only work once the file exists.`
      : 'The last project tool call failed. Its error says why: fix that, reading the file again if it may have changed, and only then repeat the call. Leave running and finishing for later.';
  }

  if (startDevServerFirst) {
    return 'Start the app now, before building features, so the person sees it take shape in the preview within the first minutes. In one step: if node_modules is missing or package.json changed, run the install with purpose "install", and start the dev script with workspace_run_command and purpose "run" (it waits for the install and answers once the preview is ready). Keep that one dev server running for the whole build: later edits reload the preview on their own, so never stop it to make a change.';
  }

  if (!progress.edited) {
    return 'Nothing has been built yet: start on the plan. New files, and starter placeholders you are replacing, go through workspace_write_file with their full source. To change part of a file, read it with line numbers and use workspace_replace_lines. Installs and quick looks at the project go through workspace_run_command. Finish only once the request itself is built.';
  }

  // Once something is edited, the first missing proof decides what comes next.
  const stillMissing: Array<[boolean, string]> = [
    [
      !progress.ran,
      'Your changes have not been run. Call workspace_run_command with purpose="run" and read what it prints.',
    ],
    [
      !progress.tested,
      'Keep building the next unfinished plan step, writing all of its files in one step. When a screen or feature is complete, run the smallest relevant check with workspace_run_command and purpose="test" (prefer an existing project script; it answers when it exits) and repair failures before moving on.',
    ],
    [
      Boolean(progress.plan?.requiresPreview) && !progress.previewReady,
      'The preview has not been seen working. Open it, or start it, and make sure the app loads before you finish.',
    ],
  ];

  return stillMissing.find(([missing]) => missing)?.[1] ?? FINISH_OR_CONTINUE;
}

/** Fixed guidance for every status that is not an unfinished build. */
const GUIDANCE_BY_STATUS: Partial<Record<AgentLoopStatus, string>> = {
  inactive: '',
  blocked: BLOCKED_GUIDANCE,
  limited: LIMITED_GUIDANCE,
  ready: READY_GUIDANCE,
};

export function getAgentLoopInstructions(progress: AgentLoopProgress) {
  const fixed = GUIDANCE_BY_STATUS[progress.status];

  if (fixed !== undefined) {
    return fixed;
  }

  if (!progress.plan) {
    return PLAN_FIRST_GUIDANCE;
  }

  const confirmed = [
    `plan=${Boolean(progress.plan)}`,
    `edits=${progress.edited}`,
    `run=${progress.ran}`,
    `checked since last edit=${progress.tested}`,
    `preview=${progress.previewReady}`,
  ].join(', ');

  return [
    BUILD_PRACTICE,
    `NEXT REQUIRED ACTION: ${nextRequiredAction(progress)}`,
    `Answer with that tool call, not with text. Steps left: ${MAX_AGENT_STEPS - progress.steps}. So far: ${confirmed}.`,
    `Recorded criteria: ${JSON.stringify(progress.plan.criteria)}. Answer each one under its id; Devr adds the proof.`,
  ].join('\n');
}
