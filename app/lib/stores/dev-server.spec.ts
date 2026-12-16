import { afterEach, describe, expect, it, vi } from 'vitest';
import { devProcesses, noteProcessExit, noteProcessOutput, noteProcessStarted, resetDevProcesses } from './dev-server';

afterEach(() => {
  vi.useRealTimers();
  resetDevProcesses();
});

describe('dev server store', () => {
  it('tracks the dev server output and how it ended, for the preview watchdog', () => {
    vi.useFakeTimers();
    noteProcessStarted({ processId: 'dev', command: 'npm run dev', purpose: 'run', startedAt: 1 });
    noteProcessOutput('dev', 'VITE ready\n');
    noteProcessOutput('other', 'ignored\n');
    vi.advanceTimersByTime(500);
    expect(devProcesses.get().run?.output).toBe('VITE ready\n');

    noteProcessOutput('dev', 'Error: boom\n');
    noteProcessExit('dev', 1);
    expect(devProcesses.get().run).toMatchObject({ exitCode: 1, output: 'VITE ready\nError: boom\n' });
  });

  it('keeps installs apart and only the tail of long output', () => {
    vi.useFakeTimers();
    noteProcessStarted({ processId: 'i', command: 'npm install', purpose: 'install', startedAt: 1 });
    noteProcessOutput('i', 'x'.repeat(10_000));
    vi.advanceTimersByTime(500);
    expect(devProcesses.get().install?.output.length).toBe(4000);
    expect(devProcesses.get().run).toBeUndefined();
  });
});
