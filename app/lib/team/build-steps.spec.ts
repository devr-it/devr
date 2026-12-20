import { describe, expect, it } from 'vitest';
import { buildSteps, isInstallCommand } from './build-steps';

const status = (steps: ReturnType<typeof buildSteps>) =>
  Object.fromEntries(steps.map((step) => [step.key, step.status]));

describe('buildSteps', () => {
  it('recognises install commands across stacks', () => {
    expect(isInstallCommand('npm install && npm run dev')).toBe(true);
    expect(isInstallCommand('pnpm add zod')).toBe(true);
    expect(isInstallCommand('pip install -r requirements.txt')).toBe(true);
    expect(isInstallCommand('npm run build')).toBe(false);
  });

  it('shows a fresh build in progress', () => {
    const steps = buildSteps({
      actions: [{ type: 'file', filePath: 'a.ts', status: 'running' }],
      closed: false,
      previewReady: false,
    });
    expect(status(steps)).toMatchObject({ plan: 'complete', files: 'running', install: 'pending', verify: 'pending' });
  });

  it('completes when the dev server runs and the preview is up', () => {
    const steps = buildSteps({
      actions: [
        { type: 'file', filePath: 'a.ts', status: 'complete' },
        { type: 'shell', content: 'npm install', status: 'complete' },
        { type: 'start', content: 'npm run dev', status: 'running' },
      ],
      closed: true,
      previewReady: true,
    });
    expect(status(steps)).toEqual({
      plan: 'complete',
      files: 'complete',
      install: 'complete',
      run: 'complete',
      verify: 'complete',
    });
    expect(steps[1].detail).toBe('1 file written');
  });

  it('marks a failed install and fails verify with the first error line', () => {
    const steps = buildSteps({
      actions: [
        { type: 'file', filePath: 'a.ts', status: 'complete' },
        { type: 'shell', content: 'npm install', status: 'failed', error: 'ERESOLVE could not resolve\nmore' },
      ],
      closed: true,
      previewReady: false,
    });
    expect(status(steps)).toMatchObject({ install: 'failed', verify: 'failed' });
    expect(steps[4].detail).toBe('ERESOLVE could not resolve');
  });

  it('skips install, run and verify for a file-only edit with no server', () => {
    const steps = buildSteps({
      actions: [{ type: 'file', filePath: 'a.ts', status: 'complete' }],
      closed: true,
      previewReady: false,
    });
    expect(status(steps)).toMatchObject({ files: 'complete', install: 'skipped', run: 'skipped', verify: 'skipped' });
  });

  it('verifies a file-only edit when a preview is already running', () => {
    const steps = buildSteps({
      actions: [{ type: 'file', filePath: 'a.ts', status: 'complete' }],
      closed: true,
      previewReady: true,
    });
    expect(status(steps).verify).toBe('complete');
  });

  it('fails verify when the running app reports an error', () => {
    const steps = buildSteps({
      actions: [
        { type: 'file', filePath: 'a.ts', status: 'complete' },
        { type: 'start', content: 'npm run dev', status: 'running' },
      ],
      closed: true,
      previewReady: true,
      previewError: 'The app shows an error: boom',
    });
    expect(steps[4]).toMatchObject({ status: 'failed', detail: 'The app shows an error: boom' });
  });

  it('uses the app test for Verify once the build went through', () => {
    const actions = [
      { type: 'file' as const, filePath: 'a.ts', status: 'complete' as const },
      { type: 'start' as const, content: 'npm run dev', status: 'running' as const },
    ];

    const running = buildSteps({
      actions,
      closed: true,
      previewReady: true,
      test: { status: 'running', detail: 'Testing the app' },
    });
    expect(running[4]).toMatchObject({ status: 'running', detail: 'Testing the app' });

    const failed = buildSteps({
      actions,
      closed: true,
      previewReady: true,
      test: { status: 'failed', detail: '1 problem found' },
    });
    expect(failed[4]).toMatchObject({ status: 'failed', detail: '1 problem found' });
  });
});
