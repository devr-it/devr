import { describe, expect, it } from 'vitest';
import {
  BOOT_WATCHDOG_MS,
  bootStatus,
  describeBoot,
  failureLine,
  lastLine,
  shouldRetryBoot,
  type BootProcess,
} from './preview-boot';

const run: BootProcess = {
  processId: 'dev',
  command: 'npm run dev',
  purpose: 'run',
  startedAt: 10_000,
  output: '\u001b[32m> vite\u001b[0m\n  ready in 300ms\n',
};

const install: BootProcess = {
  processId: 'inst',
  command: 'npm install',
  purpose: 'install',
  startedAt: 5_000,
  output: 'added 120 packages\n',
};

const base = { previewReady: false, building: true, hasFiles: true, now: 20_000 };

describe('preview boot status', () => {
  it('says the first screen is being built when no server was started yet', () => {
    const status = bootStatus({ ...base, currentTask: 'Plan the app' });
    expect(status).toEqual({ kind: 'building', task: 'Plan the app' });
    expect(describeBoot(status, false)).toMatchObject({ title: 'Building your first screen…', detail: 'Plan the app' });
  });

  it('shows installing, then starting, from the process output', () => {
    const installing = bootStatus({ ...base, install: { ...install, output: 'npm WARN deprecated x\n⠙\n' } });
    expect(installing).toEqual({ kind: 'installing', line: 'npm WARN deprecated x' });

    const starting = bootStatus({ ...base, install: { ...install, exitCode: 0 }, run });
    expect(starting).toEqual({ kind: 'starting', line: 'ready in 300ms', slow: false });

    const slow = bootStatus({ ...base, run, now: run.startedAt + BOOT_WATCHDOG_MS });
    expect(slow).toMatchObject({ kind: 'starting', slow: true });
    expect(describeBoot(slow, false).title).toBe('Still starting your app…');
  });

  it('explains a failure in one line', () => {
    const crashed = {
      ...run,
      exitCode: 1,
      output: 'compiling\nError: Cannot find module "hono"\n    at load (x.js:1)\n',
    };

    const status = bootStatus({ ...base, run: crashed });
    expect(status).toEqual({ kind: 'failed', line: 'Error: Cannot find module "hono"' });
    expect(describeBoot(status, false)).toMatchObject({ title: 'The app did not start', spinner: false });

    expect(bootStatus({ ...base, install: { ...install, exitCode: 1, output: 'npm ERR! code ERESOLVE\n' } })).toEqual({
      kind: 'failed',
      line: 'npm ERR! code ERESOLVE',
    });
  });

  it('is live as soon as the preview is ready, and idle with nothing to show', () => {
    expect(bootStatus({ ...base, previewReady: true, run })).toEqual({ kind: 'live' });
    expect(bootStatus({ ...base, building: false, hasFiles: false })).toEqual({ kind: 'idle' });
  });

  it('never shows a spinner without a reason', () => {
    for (const status of [
      bootStatus({ ...base }),
      bootStatus({ ...base, install: { ...install, output: '' } }),
      bootStatus({ ...base, run: { ...run, output: '' } }),
      bootStatus({ ...base, building: false }),
    ]) {
      const view = describeBoot(status, false);
      expect(view.detail.length).toBeGreaterThan(0);
    }
  });

  it('keeps long and noisy lines short and readable', () => {
    expect(lastLine(`${'x'.repeat(400)}\n`)!.length).toBeLessThanOrEqual(160);
    expect(lastLine('\r\n|\n')).toBeUndefined();
    expect(failureLine('all good\n')).toBe('all good');
  });
});

describe('boot watchdog', () => {
  const waiting = { previewReady: false, run, attempts: 0 };
  const after = (ms: number) => run.startedAt + ms;

  it('starts a dev server again that has not shown the app after 45 seconds, then ever more seldom', () => {
    expect(shouldRetryBoot({ ...waiting, now: after(BOOT_WATCHDOG_MS - 1) })).toBe(false);
    expect(shouldRetryBoot({ ...waiting, now: after(BOOT_WATCHDOG_MS) })).toBe(true);

    expect(shouldRetryBoot({ ...waiting, attempts: 1, now: after(BOOT_WATCHDOG_MS) })).toBe(false);
    expect(shouldRetryBoot({ ...waiting, attempts: 1, now: after(2 * BOOT_WATCHDOG_MS) })).toBe(true);

    // It never gives up: at most five minutes pass between two tries.
    expect(shouldRetryBoot({ ...waiting, attempts: 50, now: after(5 * 60_000) })).toBe(true);
  });

  it('starts a crashed dev server again, but not while installing or once the app is live', () => {
    const crashed = { ...run, exitCode: 1 };
    expect(shouldRetryBoot({ ...waiting, run: crashed, now: after(3000) })).toBe(true);
    expect(shouldRetryBoot({ ...waiting, run: crashed, attempts: 3, now: after(3000) })).toBe(false);
    expect(shouldRetryBoot({ ...waiting, install, now: after(BOOT_WATCHDOG_MS) })).toBe(false);
    expect(shouldRetryBoot({ ...waiting, previewReady: true, now: after(BOOT_WATCHDOG_MS) })).toBe(false);
    expect(shouldRetryBoot({ previewReady: false, attempts: 0, now: 999_999 })).toBe(false);
  });

  it('leaves a server alone that was stopped on purpose', () => {
    const stopped = { ...run, exitCode: 143, stopped: true };
    expect(shouldRetryBoot({ ...waiting, run: stopped, now: after(60 * 60_000) })).toBe(false);
    expect(bootStatus({ ...base, run: { ...stopped, output: '' } })).toEqual({
      kind: 'failed',
      line: 'The app was stopped.',
    });
  });
});
