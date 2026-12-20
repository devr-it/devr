import * as fc from 'fast-check';
import { it, expect, describe } from 'vitest';
import * as loop from './agentLoop';
import type { AnyMessage as Msg } from '~/lib/common/messages/conversation';

/*
 * Scenario: someone asks for a recipe box. Every helper below builds a tool
 * part in the shape the browser returns once the call has an answer.
 */

const recipePlan: loop.AgentPlan = {
  goal: 'Make a recipe box',
  steps: ['Recipe list', 'Add a recipe', 'Verify'],
  criteria: [
    { id: 'browse', description: 'Saved recipes appear in a list.' },
    { id: 'save', description: 'A new recipe is stored.' },
  ],
  requiresPreview: Boolean('web'),
};

const headless = (): loop.AgentPlan => ({ ...recipePlan, requiresPreview: false });

let seq = 100;

const uid = (prefix: string) => `${prefix}_${seq++}`;

const said = (text: string): Msg => ({ id: uid('u'), role: 'user', parts: [{ type: 'text', text }] });

const resume = (): Msg => ({
  id: uid('r'),
  role: 'user',
  parts: [{ type: 'text', text: 'carry on' }],
  metadata: { flags: [loop.AUTO_CONTINUE_FLAG] },
});

const answered = (tool: string, output: Record<string, unknown>, callId = uid(tool)) => ({
  ...{ type: 'tool-' + tool, toolCallId: callId },
  ...{ state: 'output' + '-available', output },
});

const inState = (tool: string, state: string, callId = uid(tool)) => ({
  type: 'tool-' + tool,
  toolCallId: callId,
  state,
});

const turn = (...parts: unknown[]) => ({ role: 'assistant', parts }) as Msg;

const request = said('Please make a recipe box');
const planned = (p: loop.AgentPlan = recipePlan) => answered('build_plan', { plan: p }, 'plan-1');

const saved = (callId = 'w-1', path = 'src/Recipes.tsx') =>
  answered('workspace_write_file', { written: true, path }, callId);

const RUN = 'workspace_run_command';
const POLL = 'workspace_get_process_output';
const STOP = 'workspace_stop_process';

const preview = answered(RUN, { processId: 'web', purpose: 'run', status: 'running', previewReady: true }, 'srv');

const passed = (callId = 'chk', processId = 'lint') =>
  answered(RUN, { processId, purpose: 'test', status: 'exited', exitCode: 0 }, callId);

const accepted = answered('build_finish', { completed: true }, 'done-1');

const verifiedBuild = () => [request, turn(planned(), saved(), preview, passed())];

const progressOf = (history: Msg[], on = true) => loop.getAgentLoopProgress(history, on);
const problemsOf = (history: Msg[]) => loop.getAgentCompletionProblems(progressOf(history));
const guidanceOf = (history: Msg[]) => loop.getAgentLoopInstructions(progressOf(history));

const stepMarkers = (count: number) => Array.from({ length: count }, () => ({ type: 'step-start' }));

describe('helpers', () => {
  it('marks only plan, completion and skill loading as server tools', () => {
    for (const name of ['build_plan', 'build_finish', 'use_skill']) {
      expect(loop.isServerAgentTool(name)).toBe(true);
    }

    for (const name of ['workspace_read_file', 'fetch_page', 'agent_unknown', undefined]) {
      expect(loop.isServerAgentTool(name)).toBe(false);
    }
  });

  it('spots the hidden continuation only on a flagged user message', () => {
    expect(loop.isAutoContinueMessage(resume())).toBe(true);
    expect(loop.isAutoContinueMessage(request)).toBe(false);
    expect(loop.isAutoContinueMessage(undefined)).toBe(false);
    expect(loop.isAutoContinueMessage({ ...resume(), role: 'assistant' })).toBe(false);
  });

  it('anchors on the newest typed request and skips continuations', () => {
    expect(loop.taskAnchorIndex([request, turn(), resume(), turn(), resume()])).toBe(0);
    expect(loop.taskAnchorIndex([request, turn(), said('add tags too')])).toBe(2);
    expect(loop.taskAnchorIndex([turn(), turn()])).toBe(-1);
  });

  it('strips model and provider markers from the request text', () => {
    const tagged = said('[Provider: Acme]\n[Model: quick-1]\n\n  Can it print a shopping list? ');

    expect(loop.taskRequestText([tagged, turn()])).toBe('Can it print a shopping list?');
    expect(loop.taskRequestText([turn()])).toBe('');
  });

  it('treats a block as the person’s only when it says what they owe', () => {
    expect(loop.isPersonBlocker({ blocked: true, needsFromPerson: 'A database password' })).toBe(true);
    expect(loop.isPersonBlocker({ blocked: true, needsFromPerson: '\t ' })).toBe(false);
    expect(loop.isPersonBlocker({ blocked: true, needsFromPerson: 7 })).toBe(false);
    expect(loop.isPersonBlocker({ blocked: true })).toBe(false);
    expect(loop.isPersonBlocker({ blocked: 'yes', needsFromPerson: 'key' })).toBe(false);
    expect(loop.isPersonBlocker(undefined)).toBe(false);
  });

  it('validates plan shapes strictly', () => {
    expect(loop.isAgentPlan(recipePlan)).toBe(true);
    expect(loop.isAgentPlan(headless())).toBe(true);

    const broken: unknown[] = [
      undefined,
      42,
      { ...recipePlan, goal: 3 },
      { ...recipePlan, goal: '  ' },
      { ...recipePlan, steps: [] },
      { ...recipePlan, criteria: [recipePlan.criteria[0], recipePlan.criteria[0]] },
      { ...recipePlan, steps: 'one' },
      { ...recipePlan, steps: [true] },
      { ...recipePlan, criteria: [] },
      { ...recipePlan, criteria: [{ id: 'x' }] },
      { ...recipePlan, criteria: [{ id: 2, description: 'y' }] },
      { ...recipePlan, requiresPreview: 1 },
    ];

    for (const candidate of broken) {
      expect(loop.isAgentPlan(candidate)).toBe(false);
    }
  });
});

describe('status', () => {
  it('is inactive when the loop is disabled or nobody has asked anything', () => {
    expect(progressOf(verifiedBuild(), false).status).toBe('inactive');
    expect(progressOf([turn(planned())]).status).toBe('inactive');
    expect(problemsOf([])).toContain('There is no active build task.');
  });

  it('treats any typed message as a potential build', () => {
    expect(progressOf([said('How are recipes sorted?')]).status).toBe('pending');
  });

  it('has no completion problems once planned, run, previewed and checked, yet waits for build_finish', () => {
    const p = progressOf(verifiedBuild());

    expect(p).toMatchObject({ status: 'pending', edited: true, ran: true, tested: true, previewReady: true });
    expect(loop.getAgentCompletionProblems(p)).toHaveLength(0);
    expect(progressOf([...verifiedBuild(), turn(accepted)]).status).toBe('ready');
  });

  it('names every missing proof for a reply with no tools', () => {
    const problems = problemsOf([request, turn({ type: 'text', text: 'On it.' })]);

    expect(problems).toHaveLength(3);
    expect(problems[0]).toMatch(/^There is no plan yet/);
    expect(problems[1]).toMatch(/^Nothing has been run yet/);
    expect(problems[2]).toMatch(/test.*exit.*code 0/);
  });

  it('reopens after a later edit', () => {
    const finished = [...verifiedBuild(), turn(accepted)];

    expect(progressOf([...finished, turn(saved('w-late'))])).toMatchObject({ status: 'pending', tested: false });
  });

  it('reopens after the plan is recorded again', () => {
    expect(progressOf([...verifiedBuild(), turn(accepted), turn(planned())]).status).toBe('pending');
  });

  it('reopens after a project tool error', () => {
    const broke = inState('workspace_replace_lines', 'output-error');

    expect(progressOf([...verifiedBuild(), turn(accepted), turn(broke)]).status).toBe('pending');
  });

  it('stays ready when a patch reports it changed nothing', () => {
    const unchanged = answered('workspace_patch_file', { patched: true, changed: false });

    expect(progressOf([...verifiedBuild(), turn(unchanged, accepted)]).status).toBe('ready');
  });

  it('blocks on a denied call or on a blocker the person must clear, but not on a project-only block', () => {
    const refused = inState(RUN, 'output-denied', 'refused');
    const owesKey = answered('build_finish', { completed: false, blocked: true, needsFromPerson: 'A mail API key' });
    const projectOnly = answered('build_finish', { completed: false, blocked: true });

    expect(progressOf([request, turn(planned(), refused)]).status).toBe('blocked');
    expect(progressOf([request, turn(planned(), owesKey)]).status).toBe('blocked');
    expect(progressOf([request, turn(planned(), projectOnly)]).status).toBe('pending');
  });

  it('holds completion while a project call is still unanswered', () => {
    const waiting = inState('workspace_write_file', 'approval-requested', 'held');
    const p = progressOf([...verifiedBuild(), turn(waiting, accepted)]);

    expect(p.pendingProjectCalls).toBe(true);
    expect(p.status).toBe('pending');
    expect(
      loop.getAgentCompletionProblems(p).some((text) => text.startsWith('Some project tools have not answered')),
    ).toBe(true);
  });

  it('becomes limited when the step budget is exhausted', () => {
    const p = progressOf([request, turn(...stepMarkers(loop.MAX_AGENT_STEPS), planned())]);

    expect(p.status).toBe('limited');
    expect(p.steps).toBe(loop.MAX_AGENT_STEPS);
    expect(loop.getAgentLoopInstructions(p)).toContain('carries on with the rest by itself');
  });

  it('counts one step for a tool message without markers, none for plain text', () => {
    expect(progressOf([request, turn(saved()), turn({ type: 'text', text: 'ok' })]).steps).toBe(1);
  });

  it('sums step markers across assistant messages', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 6 }), { minLength: 1, maxLength: 8 }), (counts) => {
        const turns = counts.map((n) => turn(...stepMarkers(n)));
        const total = counts.reduce((sum, n) => sum + n, 0);

        expect(progressOf([request, ...turns]).steps).toBe(total);
      }),
    );
  });
});

describe('verification rules', () => {
  it('ignores a check that is still running', () => {
    const busy = answered(RUN, { processId: 'lint', purpose: 'test', status: 'running' });

    expect(progressOf([request, turn(planned(), saved(), preview, busy)]).tested).toBe(false);
  });

  it('does not take a successful install for a check', () => {
    const install = answered(RUN, { processId: 'deps', purpose: 'install', status: 'exited', exitCode: 0 });

    expect(progressOf([request, turn(planned(), saved(), preview, install)]).tested).toBe(false);
  });

  it('rejects a check started before the newest edit even if it exits afterwards', () => {
    const started = answered(RUN, { processId: 'lint', purpose: 'test', status: 'running' });
    const later = answered(POLL, { processId: 'lint', purpose: 'test', status: 'exited', exitCode: 0 });

    expect(progressOf([request, turn(planned(), started, saved(), preview, later)]).tested).toBe(false);
  });

  it('without a preview, needs the program run after the edit and the check after the run', () => {
    const cli = answered(RUN, { processId: 'cli', purpose: 'run', status: 'exited', exitCode: 0 });
    const plan = planned(headless());

    expect(progressOf([request, turn(plan, cli, saved())]).ran).toBe(false);
    expect(progressOf([request, turn(plan, saved(), passed('early', 'e0'), cli)]).tested).toBe(false);
    expect(progressOf([request, turn(plan, saved(), cli, passed(), accepted)]).status).toBe('ready');
  });

  it('notices when the preview server is stopped', () => {
    const halted = answered(STOP, { processId: 'web', stopped: true, purpose: 'run' });
    const p = progressOf([...verifiedBuild(), turn(accepted, halted)]);

    expect(p).toMatchObject({ previewReady: false, devServerStarted: false, status: 'pending' });
    expect(loop.getAgentCompletionProblems(p)).toContain('Confirm a running preview.');
  });

  it('wants a new passing check after a failing one is fixed', () => {
    const red = answered(RUN, { processId: 'unit', purpose: 'test', status: 'exited', exitCode: 2, isError: true });
    const before = [request, turn(planned(), saved(), preview, red)];

    expect(progressOf(before)).toMatchObject({ needsCommandRepair: true, tested: false });

    const after = [...before, turn(saved('w-fix'), passed('chk-2', 'unit2'), accepted)];
    expect(progressOf(after).status).toBe('ready');
  });

  it('gathers evidence only from settled, successful project results', () => {
    const history = [
      request,
      turn(
        answered(RUN, { processId: 'boot', status: 'running' }, 'boot'),
        answered(RUN, { status: 'waiting-for-install', installProcessId: 'deps' }, 'queued'),
        answered('workspace_patch_file', { isError: true }, 'bad-patch'),
        answered('project_list_files', { files: ['a'] }, 'ls'),
        answered('build_plan', { plan: recipePlan }, 'p-ev'),
        preview,
      ),
    ];

    expect(progressOf(history).evidence).toEqual(['ls', 'srv']);
  });

  it('a check proves the build only when it comes after the edit, in either order', () => {
    fc.assert(
      fc.property(fc.boolean(), (checkBeforeEdit) => {
        const ordered = checkBeforeEdit ? [passed(), saved()] : [saved(), passed()];

        expect(progressOf([request, turn(planned(), preview, ...ordered)]).tested).toBe(!checkBeforeEdit);
      }),
    );
  });
});

describe('recovery tracking', () => {
  const installing = answered(RUN, { purpose: 'install', status: 'running', processId: 'deps' });
  const base = () => [request, turn(planned(), installing)];

  it('remembers a running install', () => {
    expect(progressOf(base()).installingProcessId).toBe('deps');
  });

  it('forgets the install once it exits', () => {
    const finished = answered(POLL, { purpose: 'install', processId: 'deps', status: 'exited', exitCode: 0 });

    expect(progressOf([...base(), turn(finished)]).installingProcessId).toBeUndefined();
  });

  it('forgets the install once it is stopped', () => {
    const halted = answered(STOP, { processId: 'deps', stopped: true });

    expect(progressOf([...base(), turn(halted)]).installingProcessId).toBeUndefined();
  });

  it('learns which install a queued dev server waits for', () => {
    const queued = answered(RUN, { purpose: 'run', status: 'waiting-for-install', installProcessId: 'deps' });
    const p = progressOf([request, turn(planned(), queued)]);

    expect(p.installingProcessId).toBe('deps');
    expect(loop.getAgentLoopInstructions(p)).toContain('(processId "deps")');
  });

  it('reads the run purpose from the call input when the output omits it', () => {
    const started = {
      ...answered(RUN, { processId: 'web', status: 'running' }),
      input: { purpose: 'run', command: 'pnpm start' },
    };

    expect(progressOf([request, turn(planned(), started)]).devServerStarted).toBe(true);
  });

  it('demands the failed file be created again until a write succeeds', () => {
    const target = 'src/Tags.tsx';
    const rejected = answered('workspace_write_file', { isError: true, retryCreatePath: target });
    const history = [request, turn(planned(), rejected, inState('workspace_patch_file', 'output-error'))];

    const p = progressOf(history);
    expect(p.retryCreatePath).toBe(target);
    expect(p.needsRepair).toBe(true);
    expect(loop.getAgentLoopInstructions(p)).toContain(`Create ${JSON.stringify(target)} with workspace_write_file`);

    const fixed = progressOf([...history, turn(saved('w-again', target))]);
    expect(fixed.retryCreatePath).toBeUndefined();
    expect(fixed.needsRepair).toBe(false);
  });
});

describe('automatic continuation', () => {
  it('carries plan and edits over and restarts the step budget', () => {
    const p = progressOf([request, turn(...stepMarkers(12), planned(), saved()), resume()]);

    expect(p.plan).toEqual(recipePlan);
    expect(p.edited).toBe(true);
    expect(p.steps).toBe(0);
  });

  it('reopens a finished build', () => {
    expect(progressOf([...verifiedBuild(), turn(accepted), resume()]).status).toBe('pending');
  });

  it('reopens a build blocked on the person', () => {
    const owes = answered('build_finish', { blocked: true, needsFromPerson: 'An invite code' });

    expect(progressOf([request, turn(planned(), owes), resume()]).status).toBe('pending');
  });

  it('completes with evidence from before the continuation', () => {
    const p = progressOf([...verifiedBuild(), resume(), turn(accepted)]);

    expect(p.status).toBe('ready');
    expect(p.evidence).toEqual(['w-1', 'srv', 'chk']);
  });

  it('a newly typed message starts over from nothing', () => {
    const p = progressOf([...verifiedBuild(), turn(accepted), said('Add tags')]);

    expect(p).toMatchObject({ status: 'pending', edited: false, evidence: [] });
    expect(p.plan).toBeUndefined();
  });
});

describe('instructions', () => {
  it('are empty while inactive', () => {
    expect(loop.getAgentLoopInstructions(progressOf(verifiedBuild(), false))).toBe('');
  });

  it('ask for a plan before anything else', () => {
    expect(guidanceOf([request])).toContain('call build_plan: a short plan');
  });

  it('start the dev server right after a web plan', () => {
    expect(guidanceOf([request, turn(planned())])).toContain('NEXT REQUIRED ACTION: Start the app now');
  });

  it('move through build, run and check stages', () => {
    expect(guidanceOf([request, turn(planned(), preview)])).toContain(
      'NEXT REQUIRED ACTION: Nothing has been built yet',
    );
    expect(guidanceOf([request, turn(planned(headless()), saved())])).toContain(
      'NEXT REQUIRED ACTION: Your changes have not been run',
    );
    expect(guidanceOf([request, turn(planned(), preview, saved())])).toContain('NEXT REQUIRED ACTION: Keep building');
    expect(guidanceOf(verifiedBuild())).toContain('Only when every planned step is built');
  });

  it('point at a failed command before anything else that remains', () => {
    const red = answered(RUN, { processId: 'web2', purpose: 'run', status: 'exited', exitCode: 1 });

    expect(guidanceOf([request, turn(planned(), saved(), red)])).toContain('A command failed.');
  });

  it('show the remaining budget and the recorded criteria', () => {
    const text = guidanceOf([request, turn(...stepMarkers(3), planned())]);

    expect(text).toContain(`Steps left: ${loop.MAX_AGENT_STEPS - 3}.`);
    expect(text).toContain(JSON.stringify(recipePlan.criteria));
  });

  it('tell the model to stop using tools when blocked', () => {
    const refused = inState(RUN, 'output-denied');

    expect(guidanceOf([request, turn(planned(), refused)])).toContain('Do not present the work as done');
  });

  it('confirm acceptance once ready', () => {
    expect(guidanceOf([...verifiedBuild(), turn(accepted)])).toContain('The completion gate accepted this task.');
  });
});

it('requires new verification when the acceptance plan changes', () => {
  const revised = answered('build_plan', { plan: { ...recipePlan, goal: 'Add recipe search' } });
  const history = [...verifiedBuild(), turn(revised)];
  expect(progressOf(history).tested).toBe(false);
  expect(progressOf([...history, turn(passed('new-check', 'search-test'))]).tested).toBe(true);
});

it('rejects a delayed result from a check started under the previous plan', () => {
  const pending = answered(RUN, { processId: 'slow', purpose: 'test', status: 'running' });
  const revised = answered('build_plan', { plan: { ...recipePlan, goal: 'Verify imports' } });
  const result = answered(POLL, { processId: 'slow', purpose: 'test', status: 'exited', exitCode: 0 });
  expect(progressOf([request, turn(planned(), saved(), preview, pending, revised, result)]).tested).toBe(false);
});
