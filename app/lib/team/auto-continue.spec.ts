import { it, expect, describe } from 'vitest';
import * as ac from './auto-continue';
import type { AnyMessage as Msg } from '~/lib/common/messages/conversation';
import * as loop from '~/lib/common/planning/agentLoop';
import { MEMORY_FILE } from '~/lib/team/project-memory';

const shopPlan: loop.AgentPlan = {
  goal: 'An online flower shop',
  steps: ['Catalogue', 'Order form'],
  criteria: [{ id: 'order', description: 'A bouquet can be ordered' }],
  requiresPreview: Boolean('yes'),
};

const typed = (content: string): Msg => ({ role: 'user', content });
const opening = typed('Make me a flower shop');

const hiddenResume: Msg = {
  role: 'user',
  metadata: { flags: ['hidden', loop.AUTO_CONTINUE_FLAG] },
  parts: [{ type: 'text', text: ac.AUTO_CONTINUE_TEXT }],
};

const ok = (tool: string, output: Record<string, unknown>, callId = tool) => ({
  ...{ type: 'tool-' + tool, toolCallId: callId },
  ...{ state: 'output' + '-available', output },
});

const turn = (...parts: object[]): Msg => ({ role: 'assistant', parts });

const RUN = 'workspace_run_command';
const planned = ok('build_plan', { plan: shopPlan });
const wroteApp = ok('workspace_write_file', { written: true, path: 'src/Shop.tsx' }, 'w-app');
const wroteMemory = ok('workspace_write_file', { written: true, path: MEMORY_FILE }, 'w-mem');
const narration = { type: 'text', text: 'The catalogue page is in place.' };
const serving = ok(RUN, { processId: 'srv', purpose: 'run', status: 'running', previewReady: true }, 'srv');
const green = ok(RUN, { processId: 'chk', purpose: 'test', status: 'exited', exitCode: 0, previewReady: true }, 'chk');
const accepted = ok('build_finish', { completed: true }, 'fin');

const building = { chatMode: 'build' as const, agentMode: true };

const decide = (messages: Msg[], extra: Partial<Parameters<typeof ac.shouldAutoContinue>[0]> = {}) =>
  ac.shouldAutoContinue({ ...building, messages, ...extra });

describe('shouldAutoContinue', () => {
  it('resumes a planned build the model left half done', () => {
    expect(decide([opening, turn(planned, wroteApp, narration)])).toBe(true);
  });

  it('resumes a build that hit the step limit', () => {
    const stepTurns = Array.from({ length: loop.MAX_AGENT_STEPS }, (_, n) =>
      turn({ type: 'step-start' }, ok('workspace_read_file', { content: 'y' }, `read-${n}`)),
    );

    expect(decide([opening, turn(planned), ...stepTurns, turn(narration)])).toBe(true);
  });

  it('uses at most the allowed number of continuations per typed request', () => {
    const one = [opening, turn(planned), hiddenResume, turn(narration)];
    const two = [...one, hiddenResume, turn(narration)];

    expect(ac.MAX_AUTO_CONTINUES).toBe(2);
    expect(ac.autoContinuesUsed(one)).toBe(1);
    expect(decide(one)).toBe(true);
    expect(ac.autoContinuesUsed(two)).toBe(2);
    expect(decide(two)).toBe(false);
  });

  it('starts counting again from a new typed request', () => {
    const exhausted = [opening, turn(planned), hiddenResume, turn(narration), hiddenResume, turn(narration)];
    const followUp = [...exhausted, typed('Add gift wrapping'), turn(planned, narration)];

    expect(ac.autoContinuesUsed(followUp)).toBe(0);
    expect(decide(followUp)).toBe(true);
  });

  it('reports zero used when nobody has typed anything', () => {
    expect(ac.autoContinuesUsed([turn(narration)])).toBe(0);
  });

  it('leaves a plain answer without a plan alone', () => {
    expect(decide([opening, turn(narration)])).toBe(false);
  });

  it('leaves a build blocked on the person alone', () => {
    const owes = ok('build_finish', { completed: false, blocked: true, needsFromPerson: 'A payment key' }, 'fin');

    expect(decide([opening, turn(planned, owes)])).toBe(false);
  });

  it('waits while a project tool has no result yet', () => {
    const waiting = { type: 'tool-' + RUN, toolCallId: 'pending', state: 'input-available', input: {} };

    expect(decide([opening, turn(planned, waiting)])).toBe(false);
  });

  it('leaves an accepted build alone when no task list was written', () => {
    expect(decide([opening, turn(planned, wroteApp, serving, green, accepted)])).toBe(false);
  });

  it('resumes an unfinished turn and one stopped by a project-side "blocker"', () => {
    const nextUp = { type: 'text', text: 'Login works. Next I will build the catalogue.' };
    const selfBlock = ok('build_finish', { completed: false, blocked: true, reason: 'a starter file throws' }, 'fin');

    expect(decide([opening, turn(planned, wroteApp, nextUp)])).toBe(true);
    expect(decide([opening, turn(planned, wroteApp, selfBlock, nextUp)])).toBe(true);
  });

  it('resumes an accepted turn while its own task list still has open items', () => {
    const history = [opening, turn(planned, wroteMemory, wroteApp, serving, green, accepted)];

    expect(decide(history, { openTasks: 2 })).toBe(true);
    expect(decide(history, { openTasks: 0 })).toBe(false);
    expect(decide([opening, turn(planned, wroteApp, serving, green, accepted)], { openTasks: 2 })).toBe(false);
    expect(loop.getAgentLoopProgress([...history, hiddenResume], true).status).toBe('pending');
  });

  it('runs only for build mode with the agent, and not after an abort, a failure or a user-last history', () => {
    const history = [opening, turn(planned, wroteApp, narration)];

    expect(decide(history, { chatMode: 'discuss' })).toBe(false);
    expect(decide(history, { agentMode: false })).toBe(false);
    expect(decide(history, { aborted: true })).toBe(false);
    expect(decide(history, { failed: true })).toBe(false);
    expect(decide([...history, hiddenResume])).toBe(false);
  });

  it('asks the AI to keep going without telling the person to type anything', () => {
    expect(ac.AUTO_CONTINUE_TEXT).toMatch(/^Keep building from where you stopped/);
    expect(ac.AUTO_CONTINUE_TEXT).not.toMatch(/type\s*["“']?continue/i);
  });
});

describe('awaitingTools', () => {
  it('is true for a call still waiting for input or approval', () => {
    for (const state of ['input-streaming', 'input-available', 'approval-requested']) {
      expect(ac.awaitingTools(turn({ type: 'tool-project_list_files', toolCallId: 'q', state }))).toBe(true);
    }
  });

  it('is false for finished calls, user messages and nothing at all', () => {
    expect(ac.awaitingTools(turn(wroteApp, narration))).toBe(false);
    expect(ac.awaitingTools(opening)).toBe(false);
    expect(ac.awaitingTools(undefined)).toBe(false);
  });
});

describe('agentWroteFile / agentWroteMemory', () => {
  it('see only saves made for the current request', () => {
    expect(ac.agentWroteFile([opening, turn(planned)])).toBe(false);
    expect(ac.agentWroteFile([opening, turn(planned, wroteApp)])).toBe(true);
    expect(ac.agentWroteFile([opening, turn(wroteApp), typed('next please')])).toBe(false);
    expect(ac.agentWroteFile([opening, turn(planned), hiddenResume, turn(wroteApp)])).toBe(true);
  });

  it('counts a patch but not a write that saved nothing', () => {
    const patched = ok('workspace_patch_file', { patched: true }, 'p');
    const skipped = ok('workspace_write_file', { written: false }, 'n');

    expect(ac.agentWroteFile([opening, turn(patched)])).toBe(true);
    expect(ac.agentWroteFile([opening, turn(skipped)])).toBe(false);
  });

  it('recognise the task list at the root or under a folder, and nothing else', () => {
    const nested = ok('workspace_write_file', { written: true, path: `/home/project/${MEMORY_FILE}` }, 'n');

    expect(ac.agentWroteMemory([opening, turn(wroteMemory)])).toBe(true);
    expect(ac.agentWroteMemory([opening, turn(nested)])).toBe(true);
    expect(ac.agentWroteMemory([opening, turn(wroteApp)])).toBe(false);
    expect(ac.agentWroteMemory([opening, turn(wroteMemory), typed('another thing')])).toBe(false);
  });
});
