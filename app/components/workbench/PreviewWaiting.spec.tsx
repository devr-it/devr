import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreviewWaiting } from './PreviewWaiting';
import { runtimeUnavailable } from '~/lib/project-runtime';
import {
  noteProcessExit,
  noteProcessStarted,
  noteProcessStopped,
  resetDevProcesses,
} from '~/lib/stores/preview/dev-server';
import { sandboxControls, sandboxState } from '~/lib/stores/sandbox';

const tool = vi.hoisted(() => vi.fn(async (_name: string, _args: unknown) => ({})));

/*
 * The preview tests set runtime availability directly. Booting the real runtime in
 * jsdom can asynchronously replace the sandbox state with a missing HTTPS warning.
 */
vi.mock('~/lib/project-runtime', async () => ({ runtimeUnavailable: (await import('nanostores')).atom(null) }));

/* The real store boots a runtime; the preview only reads the list of previews. */
vi.mock('~/lib/stores/workspace/workbench', async () => ({
  workbenchStore: { previews: (await import('nanostores')).atom([]) },
}));
vi.mock('~/lib/runtime/tools/browser-tools', () => ({ callProjectMcpTool: tool }));

const resume = vi.fn(async () => undefined);
const visibility = vi.spyOn(document, 'visibilityState', 'get');

/** Lets time pass a second at a time, so React renders in between as it does in a browser. */
async function pass(ms: number) {
  for (let left = ms; left > 0; left -= 1000) {
    await act(() => vi.advanceTimersByTimeAsync(Math.min(left, 1000)));
  }
}

const starts = () => tool.mock.calls.filter(([name]) => name === 'workspace_run_command').length;

let serial = 0;

/** A dev server that is already dead; a fresh command each time, as the retries are counted per command. */
function crashed() {
  const processId = `p-${(serial += 1)}`;
  noteProcessStarted({ processId, command: `npm run dev${serial}`, purpose: 'run', startedAt: Date.now() });
  noteProcessExit(processId, 1);

  return processId;
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility.mockReturnValue('visible');
  sandboxControls.set({ resume, refreshPreviews: async () => undefined });
  tool.mockClear();
  resume.mockClear();
});

afterEach(() => {
  runtimeUnavailable.set(null);
  resetDevProcesses();
  sandboxState.set(null);
  sandboxControls.set(null);
  vi.useRealTimers();
});

describe('PreviewWaiting', () => {
  it('shows the secure context warning when the runtime reports an insecure origin', () => {
    runtimeUnavailable.set('insecure');
    render(<PreviewWaiting building={false} hasFiles />);
    expect(screen.getByText('Previews need HTTPS or localhost')).toBeInTheDocument();
  });
  it('offers to resume a paused project, and does not restart its server by itself', async () => {
    sandboxState.set({ kind: 'paused' });
    crashed();
    render(<PreviewWaiting building={false} hasFiles />);

    expect(screen.getByText('Paused')).toBeInTheDocument();
    await pass(10 * 60_000);
    expect(tool).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('says a project waits in line, and leaves the waiting to the runtime', async () => {
    sandboxState.set({ kind: 'queued', message: 'All in use.' });
    render(<PreviewWaiting building={false} hasFiles />);

    expect(screen.getByText(/you’re in line/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('keeps trying a sandbox that did not start, while the tab is visible', async () => {
    sandboxState.set({ kind: 'failed', message: 'x', refused: false });
    render(<PreviewWaiting building={false} hasFiles />);

    await pass(5_000);
    expect(resume).toHaveBeenCalledTimes(1);

    visibility.mockReturnValue('hidden');
    await pass(5 * 60_000);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('says why a project may not be opened, without trying again', async () => {
    sandboxState.set({ kind: 'failed', message: 'You can only view this project.', refused: true });
    render(<PreviewWaiting building={false} hasFiles />);

    expect(screen.getByText('You can only view this project.')).toBeInTheDocument();
    await pass(60_000);
    expect(resume).not.toHaveBeenCalled();
  });

  it('starts a crashed server again and again, ever more seldom, while the tab is visible', async () => {
    sandboxState.set({ kind: 'running' });

    let processId = crashed();

    const command = `npm run dev${serial}`;

    tool.mockImplementation(async (name: string) => {
      if (name === 'workspace_run_command') {
        processId = `${processId}x`;
        noteProcessStarted({ processId, command, purpose: 'run', startedAt: Date.now() });
        noteProcessExit(processId, 1);
      }

      return {};
    });
    render(<PreviewWaiting building={false} hasFiles />);

    await pass(6_000);
    expect(starts()).toBe(1);
    await pass(60_000);
    expect(starts()).toBeGreaterThanOrEqual(3);

    const before = starts();
    await pass(30 * 60_000);
    expect(starts()).toBeGreaterThan(before);
    expect(starts()).toBeLessThan(before + 12);

    const shown = starts();
    visibility.mockReturnValue('hidden');
    await pass(30 * 60_000);
    expect(starts()).toBe(shown);
  });

  it('leaves a server alone that was stopped on purpose', async () => {
    sandboxState.set({ kind: 'running' });
    noteProcessStarted({ processId: 'on-purpose', command: 'npm start', purpose: 'run', startedAt: Date.now() });
    noteProcessStopped('on-purpose');
    noteProcessExit('on-purpose', 143);
    render(<PreviewWaiting building={false} hasFiles />);

    await pass(30 * 60_000);
    expect(tool).not.toHaveBeenCalled();
    expect(screen.getByText('The app was stopped.')).toBeInTheDocument();
  });
});
