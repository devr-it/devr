import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  headlineStep,
  latestBuildTest,
  plural,
  setupCopy,
  setupState,
  setupTone,
  type ActionLike,
  type ActionPhase,
} from './artifact-status';
import type { BuildStep } from '~/lib/team/build-steps';
import type { QaReport } from '~/lib/team/qa-runner';

const action = (type: string, status: ActionPhase): ActionLike => ({ type, status });

describe('setup card state', () => {
  it('is complete only when every step finished or is a running dev server', () => {
    const arbitraryAction = fc.record({
      type: fc.constantFrom('file', 'shell', 'start'),
      status: fc.constantFrom<ActionPhase>('pending', 'running', 'complete'),
    });

    fc.assert(
      fc.property(fc.array(arbitraryAction, { minLength: 1, maxLength: 8 }), (actions) => {
        const settled = actions.every((a) => a.status === 'complete' || (a.type === 'start' && a.status === 'running'));

        expect(setupState(actions, true)).toBe(settled ? 'complete' : 'running');
      }),
    );
  });

  it('puts failures before interruptions, and reads an empty closed setup as stopped', () => {
    expect(setupState([action('file', 'aborted'), action('shell', 'failed')], true)).toBe('failed');
    expect(setupState([action('file', 'aborted'), action('shell', 'complete')], true)).toBe('interrupted');
    expect(setupState([], true)).toBe('empty');
    expect(setupState([], false)).toBe('running');
  });

  it('maps states to icon tones and copy', () => {
    expect(setupTone('interrupted')).toBe('aborted');
    expect(setupTone('empty')).toBe('aborted');
    expect(setupTone('complete')).toBe('complete');
    expect(setupCopy('complete', false)).toEqual({ title: 'Project created', description: 'Starter files ready' });
    expect(setupCopy('complete', true)).toEqual({
      title: 'Project restored',
      description: 'Files restored from the last save',
    });
    expect(setupCopy('empty', false).description).toBe('There was nothing to set up.');
    expect(setupCopy('running', true).title).toBe('Restoring the project…');
  });
});

const report = (statuses: Array<'passed' | 'failed'>): QaReport =>
  ({
    results: statuses.map((status, index) => ({ title: `Check ${index}`, status })),
    scope: 'full',
    planSource: 'ai',
    startedAt: 0,
    finishedAt: 1,
    timedOut: false,
  }) as unknown as QaReport;

describe('latest build test', () => {
  const idleTest = { status: 'idle' } as const;

  it('reports the automatic app check first', () => {
    expect(latestBuildTest({ status: 'planning' }, idleTest)).toEqual({ status: 'running', detail: 'Testing the app' });
    expect(latestBuildTest({ status: 'running', done: 5, total: 5, title: '', recheck: false }, idleTest)?.detail).toBe(
      'Testing the app: 5 of 5 checks',
    );
    expect(
      latestBuildTest(
        { status: 'done', report: report(['passed', 'failed']), outcome: 'failed' as never, summary: '' },
        { status: 'running', pages: 2, startedAt: 0 },
      )?.status,
    ).toBe('failed');
  });

  it('falls back to the click-through test, and to nothing', () => {
    expect(latestBuildTest({ status: 'idle' }, { status: 'running', pages: 3, startedAt: 0 })?.detail).toBe(
      'Testing the app: 3 pages so far',
    );
    expect(
      latestBuildTest(
        { status: 'idle' },
        { status: 'passed', result: { pages: [], clicks: 0, forms: 0, problems: [] }, finishedAt: 0 },
      ),
    ).toEqual({ status: 'passed', detail: 'Tested 0 pages, 0 clicks: no problems' });
    expect(latestBuildTest({ status: 'idle' }, idleTest)).toBeUndefined();
  });
});

describe('headline step', () => {
  const step = (key: BuildStep['key'], status: BuildStep['status']): BuildStep => ({
    key,
    status,
    label: key,
    detail: '',
  });

  it('prefers a failure, then running work, then the last completed step', () => {
    expect(headlineStep([step('plan', 'complete'), step('files', 'failed'), step('run', 'running')]).key).toBe('files');
    expect(headlineStep([step('plan', 'complete'), step('files', 'running')]).key).toBe('files');
    expect(headlineStep([step('plan', 'complete'), step('files', 'complete'), step('run', 'pending')]).key).toBe(
      'files',
    );
    expect(headlineStep([step('plan', 'pending'), step('files', 'pending')]).key).toBe('plan');
  });

  it('pluralises', () => {
    expect(plural(1, 'command')).toBe('1 command');
    expect(plural(3, 'command')).toBe('3 commands');
  });
});
