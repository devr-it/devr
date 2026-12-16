import * as chatParts from '~/lib/persistence/messageMigration';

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
const SERVER_TOOLS = new Set(['agent_plan', 'agent_complete', 'use_skill']);

export const isServerAgentTool = (name: string | undefined): boolean => !!name && SERVER_TOOLS.has(name);

/*
 * Only the person can block a build, by owing it something (an answer, a key,
 * an account); agent_complete names it in needsFromPerson. A "blocked" report
 * without that is about the project, which the build fixes itself.
 */
export function isPersonBlocker(output: Record<string, unknown> | undefined): boolean {
  const owed = output?.needsFromPerson;
  return output?.blocked === true && typeof owed === 'string' && owed.trim() !== '';
}

/** One observable condition the finished build must meet. */
type PlanCriterion = { id: string; description: string };

export type AgentPlan = { goal: string; steps: string[]; criteria: PlanCriterion[]; requiresPreview: boolean };

const isString = (value: unknown): value is string => typeof value === 'string';

const isCriterion = (entry: unknown) =>
  isString((entry as PlanCriterion | null)?.id) && isString((entry as PlanCriterion | null)?.description);

export const isAgentPlan = (value: unknown): value is AgentPlan => {
  const candidate = typeof value === 'object' && value ? (value as Partial<Record<keyof AgentPlan, unknown>>) : null;

  if (!candidate) {
    return false;
  }

  const listOf = (field: unknown, accept: (entry: unknown) => boolean) => Array.isArray(field) && field.every(accept);

  return (
    isString(candidate.goal) &&
    listOf(candidate.steps, isString) &&
    listOf(candidate.criteria, isCriterion) &&
    (candidate.criteria as unknown[]).length > 0 &&
    typeof candidate.requiresPreview === 'boolean'
  );
};

type ToolOutput = Record<string, unknown>;

/** Project tools that change files on disk. */
const EDIT_TOOLS = new Set(
  ['write_file', 'replace_lines', 'patch_file', 'delete_path'].map((verb) => `project_${verb}`),
);

const COMMAND_RESULT_TOOLS = new Set(['project_run_command', 'project_get_process_output']);
const UNFINISHED_STATES = new Set(['input-streaming', 'input-available', 'approval-requested']);

const isProjectTool = (name: string) => name.startsWith('project_');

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

    if (name === 'agent_complete' && isPersonBlocker(output)) {
      this.blocked = true;
    }

    const failed = reportsFailure(output);
    const isCommandResult = COMMAND_RESULT_TOOLS.has(name);
    const processId = isString(output.processId) ? output.processId : undefined;
    const purpose = isCommandResult ? this._purposeOf(part, name, output) : output.purpose;

    if (isCommandResult) {
      this._trackProcesses(output, purpose, processId);
    }

    if (name === 'project_stop_process' && output.stopped === true) {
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

    if (name === 'agent_plan' && isAgentPlan(output.plan)) {
      [this.plan, this.planAt] = [output.plan, at];
    } else if (name === 'agent_complete' && output.completed === true) {
      this.completedAt = at;
    } else if (name === 'project_run_command' && processId) {
      this._startedAt.set(processId, at);
    }

    const changedSomething = output.written === true || output.patched === true || output.deleted === true;

    if (EDIT_TOOLS.has(name) && output.changed !== false && changedSomething) {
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

    if (name !== 'project_run_command') {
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
      if (name === 'project_write_file' && isString(output.retryCreatePath)) {
        this.retryCreatePath = output.retryCreatePath;
      }

      return;
    }

    if (output.path === this.retryCreatePath && (name === 'project_read_file' || output.written === true)) {
      this.retryCreatePath = undefined;
    }
  }

  /*
   * A run counts when a process started after the latest edit exited cleanly.
   * A check counts when it also started after the latest failure, and the app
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
        this.passingCheckAt = started > this.failureAt && appSeen() ? at : this.passingCheckAt;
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

/** Model steps an assistant message used: its step-start markers, or one step if it holds any tool call. */
function stepsIn(parts: unknown[]): number {
  const markers = parts.filter((part) => (part as { type?: unknown })?.type === 'step-start').length;
  return markers || Number(parts.some((part) => Boolean(chatParts.getToolName(part))));
}

export type AgentLoopStatus = 'inactive' | 'blocked' | 'ready' | 'limited' | 'pending';

/** Feeds every tool part since the person's request into a ledger, counting the steps of the current stretch. */
function replay(messages: AnyMessage[], anchor: number) {
  // Steps count from the newest user message, so each automatic continuation gets a fresh budget.
  const budgetStart = messages.findLastIndex((message) => message.role === 'user');
  const ledger = new BuildLedger();

  let steps = 0;

  messages.forEach((message, index) => {
    if (index <= anchor) {
      return;
    }

    if (isAutoContinueMessage(message)) {
      ledger.reopen();
      return;
    }

    // Only the assistant's turns carry tool calls; anything else contributes nothing.
    const toolParts = message.role === 'assistant' ? ((chatParts.getMessageParts(message) ?? []) as unknown[]) : [];
    steps += index > budgetStart ? stepsIn(toolParts) : 0;

    for (const part of toolParts) {
      const tool = chatParts.getToolName(part);

      if (tool) {
        ledger.record(part, tool);
      }
    }
  });

  return { ledger, steps };
}

export function getAgentLoopProgress(messages: AnyMessage[], enabled: boolean) {
  const anchor = taskAnchorIndex(messages);
  const { ledger, steps } = replay(messages, anchor);
  const { plan, editAt, failureAt, passingCheckAt, runAt, previewReady, pendingProjectCalls } = ledger;

  const tested = passingCheckAt >= 0 && passingCheckAt > editAt && passingCheckAt > failureAt;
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
    [progress.pendingProjectCalls, 'Wait for pending project tool results before completing.'],
    [!progress.plan, 'Record a plan with explicit completion criteria using agent_plan.'],
    [!progress.ran, 'Run the app or requested program and inspect the result.'],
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
  'If any planned step or unticked task in devr.md is not built yet, keep building it now: notes, the plan and a running starter are not the work. Only when every planned step is built, and a check has passed after your last edit, call agent_complete alone and report every recorded criterion by its exact ID. The server attaches evidence from successful project tool calls automatically; do not provide process IDs, command names, or guessed evidence IDs.';

const BLOCKED_GUIDANCE =
  'Stop using tools. Explain the blocker or denied operation and list unmet completion criteria without claiming success.';

const LIMITED_GUIDANCE = `The ${MAX_AGENT_STEPS}-step limit for this stretch of work was reached. Stop using tools. In one or two plain sentences, say what works now and what is still being built. Devr carries on with the rest by itself, so do not ask the person to type, reply or confirm anything to continue. Do not claim unchecked work.`;

const READY_GUIDANCE =
  'The completion gate accepted this task. Tell the person in plain words what they can do now, what you checked, and anything they must do themselves. Do not start unrelated work.';

const PLAN_FIRST_GUIDANCE =
  'Use the available project tools to list files and read relevant files if you need context for the latest request. Once you have enough context, call agent_plan with a concise plan and observable completion criteria grounded in the existing project. Record the plan before making edits or running commands. You are not blocked: editing and command tools become available the moment you call agent_plan, so never tell the person you cannot edit or run things; call agent_plan instead.';

const BUILD_PRACTICE =
  'Follow the recorded plan. Build progressively: the dev server starts right after the plan and keeps running, then build the first real screen end to end (its data, its API route and its page, with its empty state) so it shows in the preview within the first few steps, then each next screen the same way, so the preview shows the app growing. Never import a file before it exists. Make independent tool calls together in one step. Never add made-up records to fill a screen; screens start empty with a friendly first step. As you finish each task in devr.md, tick it ("- [x]") straight away, not all at the end. Inspect any remaining relevant files, then use targeted patches. Run the app/program with purpose run; use an existing live server for follow-up UI edits. Run the smallest relevant available checks with purpose test and wait for exit code 0. If a check fails, inspect its output, patch the cause, and rerun the check. Any edit after a passing check requires fresh verification. Call agent_complete alone and report each planned criterion by its exact ID; the server attaches evidence from successful project tool calls automatically. A plan or started process alone is not completion. If no automated test script exists, use an available typecheck, lint, focused runtime assertion, or smoke check and explain its limits; do not invent passing tests. If work cannot proceed, report outcome blocked with a concrete reason.';

/** The single most useful next action for a planned, unfinished build. */
function nextRequiredAction(progress: AgentLoopProgress): string {
  const startDevServerFirst = Boolean(progress.plan?.requiresPreview) && !progress.devServerStarted;
  const installing = progress.installingProcessId;

  if (installing) {
    return startDevServerFirst && !progress.edited
      ? `Dependencies are still installing (processId ${JSON.stringify(installing)}). Start the dev server now with project_run_command and purpose "run" (it waits for the install), and write the first screen's files in the same step.`
      : `The dependency install is still running: check it with project_get_process_output and processId ${JSON.stringify(installing)} (it waits for the install to exit). Wait for exit code 0 before starting the app or running checks.`;
  }

  if (progress.needsCommandRepair && !progress.retryCreatePath) {
    return 'Recover the failed command. Use its process output to check whether dependencies finished installing. Retry the dev server or check with project_run_command after the cause is resolved.';
  }

  if (progress.needsRepair) {
    return progress.retryCreatePath
      ? `Create ${JSON.stringify(progress.retryCreatePath)} with project_write_file again: its first write failed validation, so it was never saved. Send the path and the whole valid content with real line breaks. If it is long, split it into smaller complete files. Numbered patches only work once the file exists.`
      : 'Repair the latest failed project tool action. Use its exact error, reread the file if needed, and retry only after correcting the cause. Do not run or complete yet.';
  }

  if (startDevServerFirst) {
    return 'Start the app now, before building features, so the person sees it take shape in the preview within the first minutes. In one step: if node_modules is missing or package.json changed, run the install with purpose "install", and start the dev script with project_run_command and purpose "run" (it waits for the install and answers once the preview is ready). Keep that one dev server running for the whole build: later edits reload the preview on their own, so never stop it to make a change.';
  }

  if (!progress.edited) {
    return 'Follow the plan for the existing project. Use project_run_command when you need to install dependencies or check the project before editing. Use project_write_file to create files or replace a starter placeholder with complete source. For targeted edits, use project_replace_lines after a numbered read. Implement the requested changes before reporting completion.';
  }

  // Once something is edited, the first missing proof decides what comes next.
  const stillMissing: Array<[boolean, string]> = [
    [
      !progress.ran,
      'Run the changed app or program now with project_run_command and purpose="run". Inspect its output.',
    ],
    [
      !progress.tested,
      'Keep building the next unfinished plan step, writing all of its files in one step. When a screen or feature is complete, run the smallest relevant check with project_run_command and purpose="test" (prefer an existing project script; it answers when it exits) and repair failures before moving on.',
    ],
    [
      Boolean(progress.plan?.requiresPreview) && !progress.previewReady,
      'Start or inspect the app preview now. Confirm it is running before completing.',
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
    `passing check after latest changes=${progress.tested}`,
    `preview=${progress.previewReady}`,
  ].join(', ');

  return [
    BUILD_PRACTICE,
    `NEXT REQUIRED ACTION: ${nextRequiredAction(progress)}`,
    `Do not send a prose response while this action is pending. Remaining task steps: ${MAX_AGENT_STEPS - progress.steps}. Confirmed: ${confirmed}.`,
    `Recorded criteria: ${JSON.stringify(progress.plan.criteria)}. Report each criterion by its exact ID; the server attaches successful project tool-call evidence automatically.`,
  ].join('\n');
}
