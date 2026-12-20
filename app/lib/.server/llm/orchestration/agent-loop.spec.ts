/*
 * Server side of the build loop, tested through its public surface: the plan
 * schema, criteria checks, SDK-step conversion, the build_plan/build_finish
 * tools and prepareStep's per-step policy. Running example: a person asks for
 * a booking calendar and the history holds the browser's finished tool parts.
 */
import * as aiSdk from 'ai';
import * as aiTest from 'ai/test';
import * as fc from 'fast-check';
import { it, describe, expect } from 'vitest';
import * as loopMod from './agent-loop';
import * as toolInput from './project-tool-input';
import * as apiErrors from '~/lib/.server/api/errors';
import type { AnyMessage as Msg } from '~/lib/common/messages/conversation';
import * as sharedLoop from '~/lib/common/planning/agentLoop';

type Plan = sharedLoop.AgentPlan;
type Loop = ReturnType<typeof loopMod.createAgentLoopTools>;
type CompleteInput = Parameters<NonNullable<Loop['tools']['build_finish']['execute']>>[0];

const fromUser = (text: string, id = 'req-1') => ({ id, role: 'user', parts: [{ type: 'text', text }] }) as Msg;
const fromAssistant = (...parts: object[]) => ({ role: 'assistant', parts }) as unknown as Msg;

const REQUEST = fromUser('Create a booking calendar where guests reserve a slot');
const BASE_PROMPT = 'You are a careful app builder.';

const CAL_PLAN: Plan = {
  goal: 'Deliver a booking calendar',
  steps: ['Render the month grid', 'Allow slot reservation', 'Check it in the preview'],
  criteria: [
    { id: 'grid-visible', description: 'The month grid renders.' },
    { id: 'slot-booked', description: 'Reserving a slot marks it as taken.' },
  ],
  requiresPreview: Boolean('preview'),
};

const PLAN_IDS = CAL_PLAN.criteria.map(({ id }) => id);

/** A browser tool part that already has its output. */
function done(tool: string, toolCallId: string, output: object) {
  return { type: `tool-${tool}`, toolCallId, state: 'output-available', output };
}

const runCmd = (toolCallId: string, output: object) => done('workspace_run_command', toolCallId, output);

const planned = (plan: Plan = CAL_PLAN) => done('build_plan', 'pl-1', { plan });
const wroteFile = done('workspace_write_file', 'ed-cal', { written: true, path: 'src/Calendar.tsx' });
const devServer = runCmd('srv-1', { processId: 'dev', purpose: 'run', status: 'running', previewReady: true });

const unitTests = runCmd('chk-1', {
  processId: 'unit',
  purpose: 'test',
  status: 'exited',
  exitCode: 0,
  previewReady: true,
});

const RECORDED = ['ed-cal', 'srv-1', 'chk-1'];

/** A history in which every gate condition is met. */
const verifiedHistory = (plan: Plan = CAL_PLAN): Msg[] => [
  REQUEST,
  fromAssistant(planned(plan), wroteFile, devServer, unitTests),
];

const ids = (list: string[]) => list.map((id) => ({ id }));

const finishedReport = (criteria: CompleteInput['criteria']): CompleteInput => ({
  outcome: 'complete',
  summary: 'Calendar renders and booking works.',
  criteria,
});

const callOpts = { toolCallId: 'direct', messages: [], context: {} };

async function complete(loop: Loop, report: CompleteInput) {
  return (await loop.tools.build_finish.execute!(report, callOpts)) as Record<string, unknown>;
}

async function plan(loop: Loop, input: Plan) {
  return (await loop.tools.build_plan.execute!(input, callOpts)) as { plan: Plan };
}

const browserTools = (...suffixes: string[]) => suffixes.map((s) => `workspace_${s}`);

interface StepCall {
  name: string;
  id: string;
  output?: unknown;
  invalid?: boolean;
}

/** One SDK step with a result for each call that has an output. */
function sdkStep(...calls: StepCall[]) {
  const toolCalls = calls.map((c) => ({
    toolName: c.name,
    toolCallId: c.id,
    input: { from: c.name },
    invalid: c.invalid,
  }));

  const toolResults = calls.filter((c) => c.output !== undefined).map((c) => ({ toolCallId: c.id, output: c.output }));

  return { toolCalls, toolResults };
}

const loopFor = (history: Msg[], opts: { on?: boolean; preview?: boolean; tools?: string[] } = {}) =>
  loopMod.createAgentLoopTools(history, opts.on ?? true, opts.preview ?? true, opts.tools);

describe('agentPlanSchema validation', () => {
  const valid = (candidate: unknown) => loopMod.agentPlanSchema.safeParse(candidate).success;
  const chars = (n: number) => 'q'.repeat(n);

  it('accepts the example plan', () => {
    expect(valid(CAL_PLAN)).toBe(true);
  });

  it('accepts values exactly at every upper bound', () => {
    const atLimits = {
      goal: chars(800),
      steps: Array.from({ length: 10 }, (_, i) => chars(319) + i),
      criteria: Array.from({ length: 12 }, (_v, n) => ({ id: `${chars(64)}${n}`.slice(-64), description: chars(600) })),
      requiresPreview: false,
    };

    expect(valid(atLimits)).toBe(true);
  });

  it.each<[string, Partial<Record<keyof Plan, unknown>>]>([
    ['a whitespace goal', { goal: '  ' }],
    ['a whitespace step', { steps: ['  '] }],
    ['repeated work', { steps: ['Run checks', ' Run   checks '] }],
    ['blank criterion', { criteria: [{ id: 'test', description: '  ' }] }],
    [
      'padded duplicate IDs',
      {
        criteria: [
          { id: 'x', description: 'one' },
          { id: ' x ', description: 'two' },
        ],
      },
    ],
    ['an empty goal', { goal: '' }],
    ['a 801-character goal', { goal: chars(801) }],
    ['no steps', { steps: [] }],
    ['eleven steps', { steps: Array.from({ length: 11 }, (_, i) => String(i)) }],
    ['a 321-character step', { steps: [chars(321)] }],
    ['no criteria', { criteria: [] }],
    ['thirteen criteria', { criteria: Array.from({ length: 13 }, (_v, n) => ({ id: `c${n}`, description: 'fine' })) }],
    ['a 65-character criterion id', { criteria: [{ id: chars(65), description: 'fine' }] }],
    ['a 601-character description', { criteria: [{ id: 'verify', description: chars(601) }] }],
    ['a blank criterion description', { criteria: [{ id: 'only', description: '' }] }],
    ['a reused criterion id', { criteria: [CAL_PLAN.criteria[1], CAL_PLAN.criteria[1]] }],
    ['a string preview flag', { requiresPreview: 'true' }],
  ])('rejects %s', (_why, change) => {
    expect(valid({ ...CAL_PLAN, ...change })).toBe(false);
  });

  it('reports a reused criterion id with its own message', () => {
    const outcome = loopMod.agentPlanSchema.safeParse({
      ...CAL_PLAN,
      criteria: [CAL_PLAN.criteria[0], CAL_PLAN.criteria[0]],
    });

    expect(outcome.success).toBe(false);
    expect(outcome.error?.issues.map((i) => i.message)).toContain('Criterion IDs must be unique.');
  });

  it('accepts any 1-12 distinct short ids', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.stringMatching(/^[a-z0-9]{1,10}$/), { minLength: 1, maxLength: 12 }), (keys) => {
        expect(valid({ ...CAL_PLAN, criteria: keys.map((id) => ({ id, description: `check ${id}` })) })).toBe(true);
      }),
    );
  });
});

describe('criteriaReportProblems', () => {
  const expected = ids(['x', 'y', 'z']);
  const missingMsg = (id: string) => `Report planned criterion ${id} by its exact ID.`;
  const unplannedMsg = (id: string) => `Criterion ${id} is not in the recorded plan.`;
  const ONCE = 'Report each planned criterion exactly once.';

  it('is empty when each planned id appears once, in any order', () => {
    expect(loopMod.criteriaReportProblems(expected, ids(['z', 'x', 'y']))).toEqual([]);
  });

  it('lists every planned id that is absent', () => {
    expect(loopMod.criteriaReportProblems(expected, ids(['y']))).toEqual([missingMsg('x'), missingMsg('z')]);
  });

  it('flags an id the plan does not contain', () => {
    expect(loopMod.criteriaReportProblems(expected, ids(['x', 'y', 'z', 'extra']))).toEqual([unplannedMsg('extra')]);
  });

  it('asks for one report per id when an id repeats', () => {
    expect(loopMod.criteriaReportProblems(expected, ids(['x', 'y', 'y', 'z']))).toEqual([ONCE]);
  });

  it('orders problems as duplicates, then missing, then unplanned (once per occurrence)', () => {
    expect(loopMod.criteriaReportProblems(ids(['x', 'y']), ids(['w', 'w', 'x']))).toEqual([
      ONCE,
      missingMsg('y'),
      unplannedMsg('w'),
      unplannedMsg('w'),
    ]);
  });

  it('has no problems for any permutation of the plan', () => {
    const permutations = fc
      .uniqueArray(fc.string({ minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 8 })
      .chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length })));

    fc.assert(
      fc.property(permutations, ([list, shuffled]) => {
        expect(loopMod.criteriaReportProblems(ids(list), ids(shuffled))).toEqual([]);
      }),
    );
  });

  it('reports exactly the dropped ids for any subset', () => {
    const subsets = fc
      .uniqueArray(fc.stringMatching(/^[a-z]{1,4}$/), { minLength: 1, maxLength: 6 })
      .chain((list) => fc.tuple(fc.constant(list), fc.subarray(list)));

    fc.assert(
      fc.property(subsets, ([list, kept]) => {
        const dropped = list.filter((id) => !kept.includes(id));
        expect(loopMod.criteriaReportProblems(ids(list), ids(kept))).toEqual(dropped.map(missingMsg));
      }),
    );
  });
});

describe('stepsAsMessages', () => {
  const part = (name: string, toolCallId: string, state: string, output?: unknown) => ({
    type: 'tool-' + name,
    toolCallId,
    input: { from: name },
    state,
    output,
  });

  it('maps answered, rejected and pending calls to their part states', () => {
    const [msg] = loopMod.stepsAsMessages([
      sdkStep(
        { name: 'workspace_search_content', id: 'ok', output: { hits: 2 } },
        { name: 'workspace_replace_lines', id: 'rej', invalid: true },
        { name: 'workspace_run_command', id: 'wait' },
      ),
    ]);

    expect(msg.role).toBe('assistant');
    expect((msg as unknown as { parts: unknown[] }).parts).toEqual([
      { type: 'step-start' as const },
      part('workspace_search_content', 'ok', 'output-available', { hits: 2 }),
      part('workspace_replace_lines', 'rej', 'output-error'),
      part('workspace_run_command', 'wait', 'input-available'),
    ]);
  });

  it('returns an empty list for no steps', () => {
    expect(loopMod.stepsAsMessages([])).toHaveLength(0);
  });

  it('emits one message per step in order and lets a result win over the invalid flag', () => {
    const out = loopMod.stepsAsMessages([
      sdkStep({ name: 'build_plan', id: 'first', output: { n: 1 } }),
      sdkStep({ name: 'workspace_patch_file', id: 'second', output: { n: 2 }, invalid: true }),
    ]);

    const parts = out.map((m) => (m as unknown as { parts: Array<{ toolCallId?: string; state?: string }> }).parts[1]);

    expect(parts.map((p) => [p.toolCallId, p.state])).toEqual([
      ['first', 'output-available'],
      ['second', 'output-available'],
    ]);
  });
});

describe('build_plan tool', () => {
  it('turns requiresPreview on when the request needs a preview', async () => {
    expect(await plan(loopFor([REQUEST]), { ...CAL_PLAN, requiresPreview: false })).toEqual({
      plan: { ...CAL_PLAN, requiresPreview: true },
    });
  });

  it('keeps the model’s preview flag when no preview is required', async () => {
    const loop = loopFor([REQUEST], { preview: false });

    expect((await plan(loop, { ...CAL_PLAN, requiresPreview: false })).plan.requiresPreview).toBe(false);
    expect((await plan(loop, { ...CAL_PLAN, requiresPreview: true })).plan.requiresPreview).toBe(true);
  });
});

describe('build_finish reporting a blocker', () => {
  const blocker = (needsFromPerson: string | undefined): CompleteInput => ({
    outcome: 'blocked',
    summary: 'Payments need a merchant account.',
    needsFromPerson,
    criteria: [],
  });

  it('accepts a blocker that names what the person must supply, then turns tools off', async () => {
    const loop = loopFor([REQUEST]);
    const out = await complete(loop, blocker('  Create a merchant account and share the key.\n'));

    expect(out).toStrictEqual({
      completed: false,
      blocked: true,
      reason: 'Payments need a merchant account.',
      needsFromPerson: 'Create a merchant account and share the key.',
    });
    expect(loop.prepareStep({ steps: [sdkStep({ name: 'build_finish', id: 'end', output: out })] })).toStrictEqual({
      toolChoice: 'none',
    });
  });

  it.each([[undefined], [''], ['   '], ['\t\n']])('sends a blocker owing nothing (%j) back to work', async (owed) => {
    const loop = loopFor([REQUEST]);
    const out = await complete(loop, blocker(owed));

    expect(out).toStrictEqual({
      isError: true,
      completed: false,
      blocked: false,
      problems: [loopMod.NOT_BLOCKED],
      error: loopMod.NOT_BLOCKED,
    });
    expect(
      loop.prepareStep({ steps: [sdkStep({ name: 'build_finish', id: 'end', output: out })] }).toolChoice,
    ).not.toBe('none');
  });
});

describe('build_finish reporting completion', () => {
  it('lists the missing plan, run and evidence for a brand-new request', async () => {
    const out = await complete(loopFor([REQUEST]), finishedReport([]));

    expect(out).toMatchObject({ isError: true, completed: false, availableEvidence: [], plannedCriteria: [] });
    expect(out.problems).toEqual(
      expect.arrayContaining([
        'There is no plan yet. Write one with build_plan, criteria included.',
        'Nothing has been run yet. Start the app or program and look at what it does.',
        'Successful project tool-call evidence is missing.',
      ]),
    );
  });

  it('refuses when the loop is disabled', async () => {
    const out = await complete(loopFor(verifiedHistory(), { on: false }), finishedReport(ids(PLAN_IDS)));

    expect(out.completed).toBe(false);
    expect(String(out.error)).toMatch(/There is no active build task\./);
  });

  it('requires a passing test after the latest edit', async () => {
    const loop = loopFor([REQUEST, fromAssistant(planned(), wroteFile, devServer)]);

    expect(String((await complete(loop, finishedReport(ids(PLAN_IDS)))).error)).toContain(
      'with purpose test and confirm exit code 0',
    );
  });

  it('requires a running preview when only one-off commands ran', async () => {
    const compile = runCmd('cmp', { processId: 'tsc', purpose: 'run', status: 'exited', exitCode: 0 });
    const check = runCmd('tst', { processId: 'spec', purpose: 'test', status: 'exited', exitCode: 0 });
    const loop = loopFor([REQUEST, fromAssistant(planned(), wroteFile, compile, check)]);

    expect((await complete(loop, finishedReport(ids(PLAN_IDS)))).problems).toEqual(['Confirm a running preview.']);
  });

  it('waits for a project tool call that has not returned', async () => {
    const pending = { type: 'tool-workspace_run_command', toolCallId: 'hang', state: 'input-available', input: {} };
    const loop = loopFor([REQUEST, fromAssistant(planned(), wroteFile, devServer, unitTests, pending)]);

    expect(String((await complete(loop, finishedReport(ids(PLAN_IDS)))).error)).toContain(
      'Some project tools have not answered yet. Read their results first.',
    );
  });

  it.each<[string[], string]>([
    [['grid-visible'], 'Report planned criterion slot-booked by its exact ID.'],
    [[...PLAN_IDS, 'offline-mode'], 'Criterion offline-mode is not in the recorded plan.'],
    [['slot-booked', ...PLAN_IDS], 'Report each planned criterion exactly once.'],
  ])('rejects the report %j', async (reported, problem) => {
    const out = await complete(loopFor(verifiedHistory()), finishedReport(ids(reported)));

    expect(out).toMatchObject({ isError: true, completed: false, problems: [problem] });
    expect([out.plannedCriteria, out.availableEvidence]).toEqual([PLAN_IDS, RECORDED]);
  });

  it('accepts a verified build and attaches the recorded evidence in plan order', async () => {
    const report = finishedReport([
      { id: 'slot-booked', evidence: ['believe-me'] },
      { id: 'grid-visible', evidence: [] },
    ]);

    expect(await complete(loopFor(verifiedHistory()), report)).toStrictEqual({
      completed: true,
      summary: 'Calendar renders and booking works.',
      criteria: PLAN_IDS.map((id) => ({ id, evidence: RECORDED })),
    });
  });

  it('accepts complete reports and rejects partial ones whatever the plan and claims', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.stringMatching(/^[a-z][a-z0-9-]{0,9}$/), { minLength: 1, maxLength: 8 }),
        fc.array(fc.string({ minLength: 1, maxLength: 15 }), { maxLength: 5 }),
        async (keys, claimed) => {
          const customPlan = { ...CAL_PLAN, criteria: keys.map((id) => ({ id, description: `${id} holds` })) };
          const loop = loopFor(verifiedHistory(customPlan));
          const all = keys.map((id) => ({ id, evidence: claimed }));
          const good = await complete(loop, finishedReport(all));
          const short = await complete(loop, finishedReport(all.slice(1)));

          expect(good.completed).toBe(true);
          expect(good.criteria).toEqual(keys.map((id) => ({ id, evidence: RECORDED })));
          expect(short).toMatchObject({ completed: false, isError: true });
        },
      ),
      { numRuns: 30 },
    );
  });

  it('counts tool work from earlier SDK steps in the same request', async () => {
    const loop = loopFor([REQUEST, fromAssistant(planned())]);
    const serve = { processId: 'dev', purpose: 'run', status: 'running', previewReady: true };
    const lint = { processId: 'lint', purpose: 'test', status: 'exited', exitCode: 0 };

    loop.prepareStep({
      steps: [
        sdkStep({ name: 'workspace_write_file', id: 'st-w', output: { written: true } }),
        sdkStep(
          { name: 'workspace_run_command', id: 'st-s', output: serve },
          { name: 'workspace_run_command', id: 'st-l', output: lint },
        ),
      ],
    });

    const out = await complete(loop, finishedReport(ids(PLAN_IDS)));

    expect(out.completed).toBe(true);
    expect(out.criteria).toEqual(PLAN_IDS.map((id) => ({ id, evidence: ['st-w', 'st-s', 'st-l'] })));
  });
});

describe('prepareStep tool policy', () => {
  it('returns only an auto choice when the loop is disabled', () => {
    expect(loopFor([REQUEST], { on: false }).prepareStep({ steps: [] })).toStrictEqual({ toolChoice: 'auto' });
  });

  it('does not depend on how the request is phrased', () => {
    const tools = ['workspace_read_file'];
    const question = loopFor([fromUser('Is the header sticky?')], { tools });
    const command = loopFor([fromUser('Make the header sticky.')], { tools });

    expect(question.prepareStep({ steps: [] })).toEqual(command.prepareStep({ steps: [] }));
  });

  it('lets a typed message’s first step answer in words or look around', () => {
    const loop = loopFor([fromUser('is it deployed yet?')], {
      preview: false,
      tools: [...browserTools('read_file', 'write_file'), 'research_search'],
    });

    const first = loop.prepareStep({ steps: [], initialInstructions: BASE_PROMPT });

    expect(first.toolChoice).toBe('auto');
    expect(first.activeTools).toEqual(['workspace_read_file', 'build_plan']);
    expect(first.stepGuidance).toContain('answer it briefly in plain text and call no tools');
  });

  it('forces build_plan for a preview build with nothing read-only on offer', () => {
    const forcedPlan = { type: 'tool', toolName: 'build_plan' };

    expect(loopFor([REQUEST]).prepareStep({ steps: [] })).toStrictEqual({
      toolChoice: forcedPlan,
      activeTools: [forcedPlan.toolName],
    });
  });

  it('before planning, requires a tool from the read-only set plus build_plan', () => {
    const tools = [
      ...browserTools('get_process_output', 'write_file', 'search_content', 'run_command'),
      'research_search',
    ];

    const first = loopFor([REQUEST], { tools }).prepareStep({ steps: [], initialInstructions: BASE_PROMPT });

    expect(first.toolChoice).toBe('required');
    expect(first.activeTools).toEqual([...browserTools('get_process_output', 'search_content'), 'build_plan']);
    expect(first.stepGuidance).toContain('criteria someone could see being met');
  });

  it('requires a tool from the second step of a typed message', () => {
    const loop = loopFor([fromUser('switch to a serif font')], {
      preview: false,
      tools: ['workspace_find_related_files'],
    });
    const second = loop.prepareStep({
      steps: [sdkStep({ name: 'workspace_find_related_files', id: 'f1', output: { files: [] } })],
    });

    expect(second.toolChoice).toBe('required');
    expect(second.activeTools).toEqual(['workspace_find_related_files', 'build_plan']);
  });

  it('once a plan exists and no task tools were given, just requires a tool', async () => {
    const loop = loopFor([REQUEST]);
    const out = await plan(loop, CAL_PLAN);

    const afterPlan = loop.prepareStep({ steps: [sdkStep({ name: 'build_plan', id: 'pl', output: out })] });

    expect(afterPlan).toStrictEqual({ toolChoice: 'required' });
  });

  it('after planning but before any edit, opens writing, commands and web tools, but not deletion', () => {
    const tools = [...browserTools('replace_lines', 'delete_path', 'run_command', 'stop_process'), 'research_fetch'];
    const next = loopFor([REQUEST, fromAssistant(planned())], { tools }).prepareStep({ steps: [] });

    expect(next.toolChoice).toBe('required');
    expect(next.activeTools).toEqual([
      ...tools.filter((t) => t !== 'workspace_delete_path'),
      'build_plan',
      'build_finish',
    ]);
  });

  it('treats use_skill as a read-only tool before and after planning', () => {
    const tools = ['use_skill', 'workspace_delete_path', 'workspace_read_file'];
    const readOnly = ['use_skill', 'workspace_read_file'];

    expect(loopFor([REQUEST], { tools }).prepareStep({ steps: [] }).activeTools).toEqual([...readOnly, 'build_plan']);
    expect(loopFor([REQUEST, fromAssistant(planned())], { tools }).prepareStep({ steps: [] }).activeTools).toEqual([
      ...readOnly,
      'build_plan',
      'build_finish',
    ]);
  });

  it('opens all task tools once a file has been written', () => {
    const tools = ['workspace_read_file', 'workspace_delete_path'];
    const next = loopFor([REQUEST, fromAssistant(planned(), wroteFile)], { tools }).prepareStep({ steps: [] });

    expect(next.activeTools).toEqual([...tools, 'build_plan', 'build_finish']);
  });

  it('opens all task tools and asks for recovery after a missing command', () => {
    const missing = runCmd('nf', { processId: 'dev', purpose: 'run', status: 'exited', exitCode: 127 });
    const tools = ['workspace_run_command', 'workspace_delete_path'];

    const next = loopFor([REQUEST, fromAssistant(planned(), missing)], { tools }).prepareStep({
      steps: [],
      initialInstructions: BASE_PROMPT,
    });

    expect(next.activeTools).toEqual([...tools, 'build_plan', 'build_finish']);
    expect(next.stepGuidance).toContain('NEXT REQUIRED ACTION: A command failed.');
  });

  it('asks for a repair after the SDK rejected a call, and reminds to call tools properly', () => {
    const loop = loopFor([REQUEST, fromAssistant(planned(), wroteFile, devServer)]);

    const next = loop.prepareStep({
      steps: [sdkStep({ name: 'workspace_patch_file', id: 'malformed', invalid: true })],
      initialInstructions: BASE_PROMPT,
    });

    expect(next.stepGuidance).toContain('The last project tool call failed.');
    expect(next.stepGuidance).toContain('Act by calling tools.');
  });

  it('disables tools after the gate accepted and asks for a wrap-up', () => {
    const accepted = done('build_finish', 'g1', { completed: true });

    const next = loopFor([...verifiedHistory(), fromAssistant(accepted)], {
      tools: ['workspace_read_file'],
    }).prepareStep({
      steps: [],
      initialInstructions: BASE_PROMPT,
    });

    expect(next.toolChoice).toBe('none');
    expect(Object.hasOwn(next, 'activeTools')).toBe(false);
    expect(next.stepGuidance).toContain('The completion gate accepted this task.');
  });

  it('disables tools after the person denied a tool call', () => {
    const denied = { type: 'tool-workspace_delete_path', toolCallId: 'den', state: 'output-denied', input: {} };

    expect(loopFor([REQUEST, fromAssistant(planned(), denied)]).prepareStep({ steps: [] })).toStrictEqual({
      toolChoice: 'none',
    });
  });

  it('disables tools when the step budget for this stretch is spent', () => {
    const spent = Array.from({ length: sharedLoop.MAX_AGENT_STEPS }, () => ({ type: 'step-start' }));

    const next = loopFor([REQUEST, fromAssistant(...spent, planned())]).prepareStep({
      steps: [],
      initialInstructions: BASE_PROMPT,
    });

    expect(next.toolChoice).toBe('none');
    expect(next.stepGuidance).toContain(`${sharedLoop.MAX_AGENT_STEPS}-step limit`);
  });
});

describe('placement of step guidance', () => {
  it('adds no instructions when the caller gave none', () => {
    expect(Object.keys(loopFor([REQUEST]).prepareStep({ steps: [] })).sort()).toEqual(['activeTools', 'toolChoice']);
  });

  it('appends guidance under a heading to string instructions', () => {
    const next = loopFor([REQUEST]).prepareStep({ steps: [], initialInstructions: BASE_PROMPT });

    expect(next.stepGuidance?.length).toBeGreaterThan(0);
    expect(next.instructions).toBe(`${BASE_PROMPT}\n\nCurrent agent loop state:\n${next.stepGuidance}`);
  });

  it('appends guidance as one more system message to message instructions', () => {
    const sysMsg = { role: 'system' as const, content: BASE_PROMPT };
    const loop = loopFor([REQUEST]);
    const one = loop.prepareStep({ steps: [], initialInstructions: sysMsg as unknown as aiSdk.Instructions });
    const two = loop.prepareStep({ steps: [], initialInstructions: [sysMsg, sysMsg] as unknown as aiSdk.Instructions });

    expect(one.instructions).toEqual([sysMsg, { role: 'system', content: one.stepGuidance }]);
    expect(two.instructions).toEqual([sysMsg, sysMsg, { role: 'system', content: two.stepGuidance }]);
  });

  it('gives no guidance while the loop is disabled', () => {
    expect(
      loopFor([REQUEST], { on: false }).prepareStep({ steps: [], initialInstructions: BASE_PROMPT }),
    ).toStrictEqual({
      toolChoice: 'auto',
    });
  });
});

describe('inside the AI SDK', () => {
  const usage = {
    inputTokens: { total: 4, noCache: 4, cacheWrite: 0, cacheRead: 0 },
    outputTokens: { reasoning: 0, total: 2, text: 2 },
  };

  const toolCallsFinish = { unified: 'tool-calls' as const, raw: 'tool_use' };

  /** Streams a single build_plan call with the given criteria through the loop's tools. */
  async function streamPlan(criteria: unknown[]) {
    const input = JSON.stringify({ ...CAL_PLAN, criteria });
    const planCall = { toolName: 'build_plan', toolCallId: 'pl-stream', type: 'tool-call' as const, input };

    const chunks = [planCall, { type: 'finish' as const, finishReason: toolCallsFinish, usage }];
    const doStream = async () => ({ stream: aiSdk.simulateReadableStream({ chunks }) });
    const loop = loopMod.createAgentLoopTools([REQUEST], true, true);
    const { prepareStep } = loop;

    const result = await aiSdk.streamText({
      model: new aiTest.MockLanguageModelV4({ doStream }),
      prompt: 'Build the calendar.',
      tools: loop.tools,
      prepareStep,
      repairToolCall: toolInput.repairBuildToolCall,
      streamRetries: 0,
      stopWhen: aiSdk.isStepCount(1),
    });

    return Array.fromAsync(
      aiSdk.toUIMessageStream({ stream: result.stream, onError: apiErrors.toSafeStreamErrorMessage }),
    );
  }

  it('repairs plain-sentence criteria into numbered ones', async () => {
    const frames = await streamPlan(['Month grid renders', 'Slots can be reserved']);

    expect(frames.find((f) => f.type === 'tool-output-available')).toMatchObject({
      toolCallId: 'pl-stream',
      output: {
        plan: {
          ...CAL_PLAN,
          criteria: [
            { id: 'criterion-1', description: 'Month grid renders' },
            { id: 'criterion-2', description: 'Slots can be reserved' },
          ],
        },
      },
    });
  });

  it('turns a blank criterion into an input error that explains the plan format', async () => {
    const frames = await streamPlan(['Month grid renders', '  \t']);
    const failure = frames.find((f) => f.type === 'tool-input-error') as { toolCallId?: string; errorText?: string };

    expect(failure?.toolCallId).toBe('pl-stream');
    expect(failure?.errorText).toContain('every criterion needs its own id and a description');
    expect(frames.some((f) => f.type === 'tool-output-available')).toBe(false);
  });

  it('lets the model finish in words once the gate accepts', async () => {
    const gateInput = JSON.stringify(finishedReport(ids(PLAN_IDS)));

    const scripted = [
      {
        content: [{ type: 'tool-call' as const, toolCallId: 'gate', toolName: 'build_finish', input: gateInput }],
        finishReason: toolCallsFinish,
      },
      {
        content: [{ type: 'text' as const, text: 'Your booking calendar is live.' }],
        finishReason: { unified: 'stop' as const, raw: 'end_turn' },
      },
    ];

    let turn = 0;

    const doGenerate = async () => ({ ...scripted[turn++], usage, warnings: [] });
    const model = new aiTest.MockLanguageModelV4({ doGenerate });
    const loop = loopMod.createAgentLoopTools(verifiedHistory(), true, true);
    const { prepareStep } = loop;

    const result = await aiSdk.generateText({
      model,
      system: BASE_PROMPT,
      prompt: 'Finish up.',
      tools: loop.tools,
      prepareStep,
      stopWhen: aiSdk.isStepCount(4),
    });

    expect(result.steps.length).toBe(2);
    expect(result.text).toBe('Your booking calendar is live.');
    expect((result.steps[0].toolResults[0].output as { completed: boolean }).completed).toBe(true);
    expect(model.doGenerateCalls.map((c) => c.toolChoice)).toEqual([{ type: 'required' }, { type: 'none' }]);

    const [systemPart] = model.doGenerateCalls[1].prompt;

    expect(systemPart.role).toBe('system');
    expect(String(systemPart.content)).toContain(BASE_PROMPT);
    expect(String(systemPart.content)).toContain('The completion gate accepted this task.');
  });
});
