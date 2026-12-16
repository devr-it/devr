import { describe, expect, it } from 'vitest';
import { EMPTY_AUTO_FIX, MAX_AUTO_FIXES, recordAutoFix, type AutoFixState } from './auto-fix';
import { QaCycleController, type QaCycleDeps } from './qa-cycle';
import type { QaPlan } from './qa-plan';
import type { QaCheckResult, QaReport, QaRunOptions } from './qa-runner';
import type { QaView } from '~/lib/stores/qa';

const plan: QaPlan = {
  source: 'deterministic',
  checks: ['load', 'flow', 'mobile'].map((id) => ({
    id,
    title: id,
    kind: 'screen' as const,
    steps: [{ do: 'expectNotBlank' as const }],
    source: 'files' as const,
  })),
};

/** A fake app whose broken checks get fixed after `fixAfter[id]` fix turns. */
function setup(options: { broken: Record<string, number>; preview?: string | null; canRun?: boolean }) {
  let fixTurns = 0;
  let autoFix: AutoFixState = EMPTY_AUTO_FIX;

  const views: QaView[] = [];
  const runs: (string[] | 'all')[] = [];
  const fixes: string[] = [];

  const deps: QaCycleDeps = {
    previewUrl: async () => (options.preview === undefined ? 'https://app.test' : options.preview),
    files: () => ({}),
    buildPlan: async () => plan,
    async run(qaPlan: QaPlan, _url: string, runOptions: QaRunOptions): Promise<QaReport> {
      runs.push(runOptions.only ? [...runOptions.only] : 'all');

      const results: QaCheckResult[] = qaPlan.checks
        .filter((check) => !runOptions.only || runOptions.only.includes(check.id))
        .map((check) => {
          const broken = (options.broken[check.id] ?? 0) > fixTurns;
          return broken
            ? {
                id: check.id,
                title: check.id,
                kind: check.kind,
                status: 'failed',
                note: 'broken',
                evidence: {
                  step: 's',
                  expected: 'e',
                  observed: `${check.id} broken`,
                  consoleErrors: [],
                  failedRequests: [],
                },
              }
            : { id: check.id, title: check.id, kind: check.kind, status: 'passed' };
        });

      return {
        results,
        scope: runOptions.scope ?? 'full',
        planSource: 'deterministic',
        startedAt: 0,
        finishedAt: 0,
        timedOut: false,
      };
    },
    canRun: () => options.canRun ?? true,
    busy: () => false,
    autoFix: () => autoFix,
    sendFix(alert, message) {
      autoFix = recordAutoFix(autoFix, alert);
      fixes.push(message(autoFix.attempts, autoFix));
    },
    setView: (view) => views.push(view),
    setActive: () => undefined,
    sleep: async () => undefined,
  };

  const controller = new QaCycleController(deps);

  /** The fix turn the controller asked for: the build changes files, then the turn ends. */
  const fixTurn = async () => {
    fixTurns++;
    controller.turnStarted();
    await controller.afterTurn(true);
  };

  return { controller, views, runs, fixes, fixTurn, last: () => views[views.length - 1] };
}

describe('QA cycle', () => {
  it('passes quietly when everything works', async () => {
    const qa = setup({ broken: {} });
    await qa.controller.afterTurn(true);

    expect(qa.runs).toEqual(['all']);
    expect(qa.fixes).toEqual([]);
    expect(qa.last()).toMatchObject({ status: 'done', outcome: 'passed' });
  });

  it('fixes, re-checks only what failed, then runs everything once more', async () => {
    const qa = setup({ broken: { flow: 1 } });
    await qa.controller.afterTurn(true);

    expect(qa.fixes).toHaveLength(1);
    expect(qa.fixes[0]).toContain('flow broken');
    expect(qa.last()).toMatchObject({ status: 'fixing', round: 1 });
    expect(qa.controller.fixPending).toBe(true);

    await qa.fixTurn();

    expect(qa.runs).toEqual(['all', ['flow'], 'all']);
    expect(qa.last()).toMatchObject({
      status: 'done',
      outcome: 'passed',
      summary: expect.stringContaining('fixed 1 problem along the way: flow'),
    });
  });

  it(`stops after ${MAX_AUTO_FIXES} fixes and says what is left`, async () => {
    const qa = setup({ broken: { mobile: 99 } });
    await qa.controller.afterTurn(true);

    for (let turn = 0; turn < 5 && qa.controller.fixPending; turn++) {
      await qa.fixTurn();
    }

    // The same failure twice in a row stops the loop before the budget runs out.
    expect(qa.fixes.length).toBeLessThanOrEqual(MAX_AUTO_FIXES);
    expect(qa.last()).toMatchObject({ status: 'done', outcome: expect.stringMatching(/stuck|needs-attention/) });
    expect((qa.last() as { summary: string }).summary).toContain('still needs attention: mobile');
  });

  it('re-checks after a fix turn even when the fix changed no files', async () => {
    const qa = setup({ broken: { load: 1 } });
    await qa.controller.afterTurn(true);
    await qa.controller.afterTurn(false);

    expect(qa.runs).toEqual(['all', ['load']]);
  });

  it('does nothing after a turn that changed nothing, or where it may not run', async () => {
    const idle = setup({ broken: {} });
    await idle.controller.afterTurn(false);
    expect(idle.runs).toEqual([]);

    const viewOnly = setup({ broken: {}, canRun: false });
    await viewOnly.controller.afterTurn(true);
    expect(viewOnly.runs).toEqual([]);
  });

  it('says so when the preview never started', async () => {
    const qa = setup({ broken: {}, preview: null });
    await qa.controller.afterTurn(true);

    expect(qa.last()).toMatchObject({ status: 'unavailable' });
    expect(qa.runs).toEqual([]);
  });

  it('a message from the person ends the cycle', async () => {
    const qa = setup({ broken: { flow: 99 } });
    await qa.controller.afterTurn(true);
    qa.controller.userMessage();

    expect(qa.controller.fixPending).toBe(false);
    expect(qa.last()).toEqual({ status: 'idle' });
  });
});
