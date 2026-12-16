import { tool as defineTool, type Instructions } from 'ai';
import { z } from 'zod';
import * as loopState from '~/lib/common/agentLoop';
import type * as messageFormat from '~/lib/persistence/messageMigration';

type AnyMessage = messageFormat.AnyMessage;

/*
 * Server side of the build loop. Two tools live here: agent_plan records the
 * plan, agent_complete is the gate that decides whether a build may finish.
 * Every project tool runs in the browser. Before each model step, prepareStep
 * re-reads where the build stands and narrows which tools are on offer and
 * whether one must be called.
 */

const boundedText = (max: number) => z.string().min(1).max(max);

const plannedCriterion = z.object({ id: boundedText(40), description: boundedText(400) });

const hasDistinctIds = (plan: { criteria: Array<{ id: string }> }) => {
  const ids = plan.criteria.map(({ id }) => id);
  return new Set(ids).size === ids.length;
};

/** What agent_plan takes: a goal, up to six steps, and the checks that prove it is done. */
const planShape = {
  goal: boundedText(500),
  steps: z.array(boundedText(250)).min(1).max(6),
  criteria: z.array(plannedCriterion).min(1).max(8),

  /** Whether the work has to be seen running in the preview before it may finish. */
  requiresPreview: z.boolean(),
};

export const agentPlanSchema = z.object(planShape).refine(hasDistinctIds, 'Criterion IDs must be unique.');

/** The answer to a "blocked" report that names nothing the person must provide. */
export const NOT_BLOCKED =
  'This is not a blocker: only something the person must provide (an answer, a key, an account, unlocking a locked file) is. Errors, crashes and failing checks in the project, starter files included, are yours to fix within the rules (for sign-in code: keep it secure, but make it run). Fix the cause and keep building the remaining work. If you truly need something from the person, call agent_complete again with outcome blocked and say what in needsFromPerson.';

const projectTools = (...names: string[]) => names.map((name) => `project_${name}`);

/** Offered before a plan exists: tools that only look, plus loading team skills. */
const BEFORE_PLAN = new Set([
  'use_skill',
  ...projectTools('list_paths', 'read_file', 'search_content', 'find_related_files', 'get_process_output'),
]);

/*
 * Offered from the plan up to the first edit: looking, writing, running and
 * the web. Anything destructive (deleting) stays locked until a first edit
 * lands or a failed command has to be recovered.
 */
const BEFORE_FIRST_EDIT = new Set([
  ...BEFORE_PLAN,
  ...projectTools('write_file', 'replace_lines', 'patch_file', 'create_directory', 'run_command', 'stop_process'),
  'web_search',
  'web_fetch',
]);

const FIRST_STEP_CHOICE =
  'If the latest message only asks a question, checks on progress or comments, and changes nothing in the project, answer it briefly in plain text and call no tools. Otherwise start the work with the tools.';

const CALL_TOOLS_PROPERLY =
  'Use the supplied tools interface to make actual tool calls. Never print tool-call JSON or a promise to act in place of calling a tool. Follow each tool input schema exactly.';

const PLAN_TOOL_DESCRIPTION =
  'Record a concise task plan and observable completion criteria before editing. Each criterion has an id and a description. Use unique, stable IDs. Require a preview for a web app, and preserve the existing project on follow-up requests.';

const COMPLETE_TOOL_DESCRIPTION =
  'Finish the current task only after running it and passing relevant checks after the latest edit. Report every planned criterion by its exact ID. The server attaches evidence from successful project tool calls automatically; do not provide process IDs, command names, or guessed evidence IDs. Use outcome blocked only when the work cannot go on without something only the person can provide, and say what in needsFromPerson. An error, crash or failing check in the project, including in starter files, is not a blocker: fix it and keep going.';

const NEEDS_FROM_PERSON_HINT =
  'With outcome blocked: the question or the thing only the person can provide (an answer, an API key, an account, unlocking a locked file), in plain words. Leave empty when the obstacle is in the project itself.';

const reportedCriterion = z.object({ id: boundedText(40), evidence: z.array(boundedText(256)).max(20).optional() });

const FINISH_OUTCOMES = ['complete', 'blocked'] as const;

const finishReportSchema = z.object({
  outcome: z.enum(FINISH_OUTCOMES),
  summary: boundedText(1000),
  needsFromPerson: z.string().max(500).optional().describe(NEEDS_FROM_PERSON_HINT),
  criteria: z.array(reportedCriterion).max(8),
});

type FinishReport = z.infer<typeof finishReportSchema>;

/** What is wrong with a completion report's criteria, compared with the recorded plan (empty when nothing). */
export function criteriaReportProblems(
  planned: ReadonlyArray<{ id: string }>,
  reported: ReadonlyArray<{ id: string }>,
): string[] {
  const expected = planned.map(({ id }) => id);
  const given = reported.map(({ id }) => id);
  const givenOnce = new Set(given);

  const duplicate = givenOnce.size !== given.length ? ['Report each planned criterion exactly once.'] : [];

  const missing = expected
    .filter((id) => !givenOnce.has(id))
    .map((id) => `Report planned criterion ${id} by its exact ID.`);

  const unplanned = given
    .filter((id) => !expected.includes(id))
    .map((id) => `Criterion ${id} is not in the recorded plan.`);

  return [...duplicate, ...missing, ...unplanned];
}

/** Gate for outcome "complete". The evidence attached is always what the tool calls recorded, never the model's claim. */
function gateCompletion(report: FinishReport, progress: loopState.AgentLoopProgress) {
  const criterionIds = (progress.plan?.criteria ?? []).map(({ id }) => id);

  const issues = [
    ...loopState.getAgentCompletionProblems(progress),
    ...criteriaReportProblems(
      criterionIds.map((id) => ({ id })),
      report.criteria,
    ),
  ];

  if (!progress.evidence.length) {
    issues.push('Successful project tool-call evidence is missing.');
  }

  if (issues.length) {
    return {
      isError: true,
      completed: false,
      problems: issues,
      plannedCriteria: criterionIds,
      availableEvidence: [...progress.evidence],
      error: issues.join(' '),
    };
  }

  return {
    completed: true,
    summary: report.summary,
    criteria: criterionIds.map((id) => ({ id, evidence: progress.evidence })),
  };
}

/** Gate for outcome "blocked": accepted only when it says what the person has to provide. */
function gateBlocker(report: FinishReport) {
  const ask = (report.needsFromPerson ?? '').trim();

  if (!ask) {
    return { isError: true, completed: false, blocked: false, problems: [NOT_BLOCKED], error: NOT_BLOCKED };
  }

  return { completed: false, blocked: true, reason: report.summary, needsFromPerson: ask };
}

/** One tool call of an SDK step, as far as this module reads it. */
type StepCall = { toolCallId: string; toolName: string; input: unknown; invalid?: boolean };

/** A tool's answer within an SDK step. */
type StepResult = { output: unknown; toolCallId: string };

/** The parts of an SDK step this module reads. */
type SdkStep = {
  toolCalls: Array<StepCall>;
  toolResults: Array<StepResult>;
};

function callState(answered: boolean, invalid: boolean | undefined) {
  if (answered) {
    return 'output-available';
  }

  return invalid ? 'output-error' : 'input-available';
}

/** Re-expresses this request's SDK steps as the assistant messages the browser would have sent back. */
export function stepsAsMessages(steps: readonly SdkStep[]): AnyMessage[] {
  return steps.map(({ toolCalls, toolResults }) => {
    const resultById = new Map<string, unknown>();

    for (const result of toolResults) {
      resultById.set(result.toolCallId, result.output);
    }

    const toolParts = toolCalls.map(({ toolName, toolCallId, input, invalid }) => ({
      type: `tool-${toolName}`,
      toolCallId,
      input,
      state: callState(resultById.has(toolCallId), invalid),
      output: resultById.get(toolCallId),
    }));

    return { role: 'assistant', parts: [{ type: 'step-start' }, ...toolParts] } as AnyMessage;
  });
}

/*
 * Attaches a step's guidance to the caller's own instructions: appended when
 * they are text, added as an extra system message otherwise. Empty guidance or
 * no caller instructions leaves the step's instructions untouched.
 */
function attachGuidance(base: Instructions | undefined, guidance: string) {
  if (!guidance || base === undefined) {
    return {};
  }

  if (typeof base === 'string') {
    return {
      stepGuidance: guidance,
      instructions: `${base}\n\nCurrent agent loop state:\n${guidance}` as Instructions,
    };
  }

  const systemMessages = Array.isArray(base) ? base : [base];

  return {
    stepGuidance: guidance,
    instructions: [...systemMessages, { role: 'system' as const, content: guidance }] as Instructions,
  };
}

type LoopToolName = 'agent_plan' | 'agent_complete';
type StepToolChoice = 'none' | 'auto' | 'required' | { type: 'tool'; toolName: 'agent_plan' };

/**
 * The plan/complete tools plus the per-step policy for one chat request.
 * `taskToolNames` are the browser-run tools offered this request; without them
 * prepareStep only sets the tool choice.
 */
export function createAgentLoopTools<TaskToolName extends string = never>(
  history: Array<AnyMessage>,
  enabled: boolean,
  previewRequired: boolean,
  taskToolNames?: Array<TaskToolName>,
) {
  // History plus the SDK steps taken so far in this request; prepareStep keeps it current.
  let transcript = history;

  const readOnlyTools = (taskToolNames ?? []).filter((name) => BEFORE_PLAN.has(name));

  const tools = {
    agent_plan: defineTool({
      description: PLAN_TOOL_DESCRIPTION,
      inputSchema: agentPlanSchema,
      execute: async (plan) => ({ plan: { ...plan, requiresPreview: plan.requiresPreview || previewRequired } }),
    }),
    agent_complete: defineTool({
      description: COMPLETE_TOOL_DESCRIPTION,
      inputSchema: finishReportSchema,
      execute: async (report) => {
        if (report.outcome === 'blocked') {
          return gateBlocker(report);
        }

        return gateCompletion(report, loopState.getAgentLoopProgress(transcript, enabled));
      },
    }),
  };

  function prepareStep(options: { steps: SdkStep[]; initialInstructions?: Instructions }): {
    /** The caller's instructions with this step's guidance attached. */
    instructions?: Instructions | undefined;

    /** The step's guidance on its own, so the caller can place it after the cached prefix. */
    stepGuidance?: string;
    toolChoice: StepToolChoice;
    activeTools?: Array<TaskToolName | LoopToolName>;
  } {
    transcript = history.concat(stepsAsMessages(options.steps));

    const progress = loopState.getAgentLoopProgress(transcript, enabled);

    const loopOff = progress.status === 'inactive';

    if (loopOff) {
      return { toolChoice: 'auto' };
    }

    // On a typed request's very first step, the model itself judges whether a change is being asked for.
    const openingStep = !previewRequired && options.steps.length === 0 && progress.steps === 0 && !progress.plan;
    const pending = progress.status === 'pending';

    const notes = [loopState.getAgentLoopInstructions(progress)];

    if (openingStep) {
      notes.push(FIRST_STEP_CHOICE);
    }

    if (pending) {
      notes.push(CALL_TOOLS_PROPERLY);
    }

    const placed = attachGuidance(options.initialInstructions, notes.filter((note) => note).join('\n'));

    if (!pending) {
      return { ...placed, toolChoice: 'none' };
    }

    const planned = Boolean(progress.plan);

    if (!planned) {
      const toolChoice: StepToolChoice = openingStep
        ? 'auto'
        : readOnlyTools.length
          ? 'required'
          : { type: 'tool', toolName: 'agent_plan' };

      return { ...placed, toolChoice, activeTools: [...readOnlyTools, 'agent_plan'] };
    }

    if (!taskToolNames) {
      return { ...placed, toolChoice: 'required' };
    }

    const everythingOpen = progress.edited || progress.needsCommandRepair;
    const offered = taskToolNames.filter((name) => everythingOpen || BEFORE_FIRST_EDIT.has(name));

    return { ...placed, toolChoice: 'required', activeTools: [...offered, 'agent_plan', 'agent_complete'] };
  }

  return { tools, prepareStep };
}
