import { it, expect, describe } from 'vitest';
import * as strip from './build-progress';
import type { AnyMessage as Msg } from '~/lib/common/messages/conversation';
import type * as loop from '~/lib/common/planning/agentLoop';

const gardenPlan: loop.AgentPlan = {
  goal: 'Grow a garden planner',
  steps: ['Beds', 'Watering'],
  criteria: [{ id: 'beds', description: 'Beds can be drawn' }],
  requiresPreview: Boolean('preview'),
};

const ask: Msg = { role: 'user', content: 'Make a garden planner' };

const ok = (tool: string, output: Record<string, unknown>, callId = tool) => ({
  ...{ type: 'tool-' + tool, toolCallId: callId },
  ...{ state: 'output' + '-available', output },
});

const reply = (...parts: object[]): Msg => ({ role: 'assistant', parts });

const RUN = 'workspace_run_command';
const recorded = (p = gardenPlan) => ok('build_plan', { plan: p });
const edit = ok('workspace_write_file', { written: true, changed: true }, 'edit');
const serving = ok(RUN, { processId: 'site', purpose: 'run', status: 'running', previewReady: true });

const green = ok(
  RUN,
  { processId: 'vitest', purpose: 'test', status: 'exited', exitCode: 0, previewReady: true },
  'tst',
);

const closed = ok('build_finish', { completed: true }, 'fin');

const doneCount = (history: Msg[]) => strip.planTasks(history)!.tasks.filter((t) => t.done).length;

const sourceOf = (memory: Array<{ text: string; done: boolean }>, history: Msg[]) =>
  strip.stripProgress(memory, history)?.source;

describe('build progress strip', () => {
  it('shows nothing until a plan exists', () => {
    expect(strip.planTasks([ask])).toBeNull();
    expect(strip.stripProgress([], [ask])).toBeNull();
  });

  it('falls back to the memory checklist when there is no plan', () => {
    const memory = [{ text: 'Sketch beds', done: false }];

    expect(strip.stripProgress(memory, [ask])).toEqual({ source: 'memory', tasks: memory });
  });

  it('lists the milestones of a web plan with the goal in the middle', () => {
    const texts = strip.planTasks([ask, reply(recorded())])!.tasks.map((t) => t.text);

    expect(texts).toEqual([
      'Plan the app',
      'Show the app in the preview',
      gardenPlan.goal,
      'Check that it works',
      'Confirm every goal is met',
    ]);
  });

  it('drops the preview milestone for a plan without a preview', () => {
    const texts = strip.planTasks([ask, reply(recorded({ ...gardenPlan, requiresPreview: false }))])!.tasks;

    expect(texts.map((t) => t.text)).not.toContain('Show the app in the preview');
    expect(texts).toHaveLength(4);
  });

  it('ticks milestones off as the build moves along', () => {
    expect(doneCount([ask, reply(recorded())])).toBe(1);
    expect(doneCount([ask, reply(recorded(), serving)])).toBe(2);
    expect(doneCount([ask, reply(recorded(), serving, edit, green)])).toBe(4);

    const all = strip.planTasks([ask, reply(recorded(), serving, edit, green, closed)])!;
    expect(all.finished).toBe(true);
    expect(all.tasks.every((t) => t.done)).toBe(true);
  });

  it('follows the plan while the checklist lags, and the checklist once it leads or the build is done', () => {
    const running = [ask, reply(recorded(), serving)];

    const fresh = [
      { text: 'Beds screen', done: false },
      { text: 'Watering log', done: false },
    ];

    expect(sourceOf(fresh, running)).toBe('plan');
    expect(sourceOf([{ text: 'Previous job', done: true }], running)).toBe('plan');

    const leading = [
      { text: 'Beds screen', done: true },
      { text: 'Watering log', done: true },
      { text: 'Reminders', done: false },
    ];
    expect(sourceOf(leading, running)).toBe('memory');

    const complete = [ask, reply(recorded(), serving, edit, green, closed)];
    expect(sourceOf(fresh, complete)).toBe('memory');
    expect(sourceOf([], complete)).toBe('plan');
  });
});
