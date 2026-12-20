import { useStore } from '@nanostores/react';
import { useEffect, useRef, useState } from 'react';
import { runtimeUnavailable } from '~/lib/project-runtime';
import { RUNTIME_PROBLEM_TEXT } from '~/lib/project-runtime/availability';
import { currentBuildTask, devProcesses } from '~/lib/stores/preview/dev-server';
import { qaDataBusy } from '~/lib/stores/qa';
import { sandboxControls, sandboxState } from '~/lib/stores/sandbox';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import { bootStatus, describeBoot, describeSandbox, shouldRetryBoot } from '~/lib/team/preview-boot';

/** The current time, refreshed every few seconds while `ticking`, so slow starts are noticed. */
function useClock(ticking: boolean, intervalMs = 3000) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!ticking) {
      return undefined;
    }

    setNow(Date.now());

    const timer = setInterval(() => setNow(Date.now()), intervalMs);

    return () => clearInterval(timer);
  }, [ticking, intervalMs]);

  return now;
}

/** Tries so far. Kept outside the component, which goes away each time the app shows for a moment. */
const attempts = { command: '', count: 0, at: 0 };

/** This long after the last try, a crash is a new story. */
const FORGET_ATTEMPTS_MS = 10 * 60_000;

/*
 * Starts a dev server again when it has had 45 seconds without serving, or
 * crashed, and keeps trying (ever more seldom) while the tab is visible. Not
 * while the app check has stopped the server on purpose, nor while the sandbox
 * is paused or waiting for a slot: there the server is not the problem.
 */
function useStartupRetry(previewReady: boolean, now: number) {
  const { run, install } = useStore(devProcesses);
  const checkHoldsServer = useStore(qaDataBusy);
  const sandbox = useStore(sandboxState);
  const heldBack = useRef<string>(undefined);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    if (checkHoldsServer) {
      if (run && run.exitCode !== undefined) {
        heldBack.current = run.processId;
      }

      return;
    }

    if (run && (run.command !== attempts.command || Date.now() - attempts.at > FORGET_ATTEMPTS_MS)) {
      Object.assign(attempts, { command: run.command, count: 0 });
    }

    if (retrying || !run || run.processId === heldBack.current) {
      return;
    }

    if (document.visibilityState === 'hidden' || (sandbox && sandbox.kind !== 'running')) {
      return;
    }

    if (!shouldRetryBoot({ previewReady, run, install, attempts: attempts.count, now })) {
      return;
    }

    const stuck = run;
    Object.assign(attempts, { count: attempts.count + 1, at: Date.now() });
    setRetrying(true);

    void (async () => {
      try {
        const { callProjectMcpTool } = await import('~/lib/runtime/tools/browser-tools');

        if (stuck.exitCode === undefined) {
          await callProjectMcpTool('workspace_stop_process', { processId: stuck.processId });
        }

        await callProjectMcpTool('workspace_run_command', { command: stuck.command, purpose: 'run' });
      } catch {
        // The status line keeps showing the server's own output, which says why.
      } finally {
        const { run: current } = devProcesses.get();

        // Stopped for a start that did not work: that was not someone's wish, so try again later.
        if (current?.processId === stuck.processId && current.stopped) {
          devProcesses.setKey('run', { ...current, stopped: false });
        }

        setRetrying(false);
      }
    })();
  }, [previewReady, run, install, now, retrying, checkHoldsServer, sandbox]);

  return { run, install, retrying };
}

/** A sandbox that could not be started is tried again by itself: after 5 seconds, then up to a minute apart. */
const SANDBOX_RETRY_MS = { first: 5_000, most: 60_000 };

function useSandboxRetry(failed: boolean, running: boolean) {
  const controls = useStore(sandboxControls);
  const delay = useRef(SANDBOX_RETRY_MS.first);

  useEffect(() => {
    if (running) {
      delay.current = SANDBOX_RETRY_MS.first;
    }
  }, [running]);

  useEffect(() => {
    if (!failed || !controls) {
      return undefined;
    }

    // Coming back to the tab tries again at once (devr-runtime/boot.ts); hidden, there is no hurry.
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        delay.current = Math.min(delay.current * 2, SANDBOX_RETRY_MS.most);
        void controls.resume().catch(() => undefined);
      }
    }, delay.current);

    return () => clearInterval(timer);
  }, [failed, controls]);
}

/** What the preview area says before the app is serving: building, installing, starting, failed, or empty. */
export function PreviewWaiting({ building, hasFiles }: { building: boolean; hasFiles: boolean }) {
  const previews = useStore(workbenchStore.previews);
  const currentTask = useStore(currentBuildTask);
  const previewReady = previews.some((preview) => preview.ready);
  const now = useClock(!previewReady);
  const { run, install, retrying } = useStartupRetry(previewReady, now);

  const sandbox = useStore(sandboxState);
  useSandboxRetry(sandbox?.kind === 'failed' && !sandbox.refused, sandbox?.kind === 'running');

  const runtimeProblem = useStore(runtimeUnavailable);
  const status = bootStatus({ previewReady, building, hasFiles, run, install, currentTask, now });

  if (runtimeProblem) {
    const problem = RUNTIME_PROBLEM_TEXT[runtimeProblem];

    return (
      <div
        role="status"
        className="flex h-full w-full flex-col items-center justify-center gap-3 bg-devr-elements-background-depth-1 px-6 text-center"
      >
        <span className="i-ph:plugs text-3xl text-devr-elements-textTertiary" aria-hidden="true" />
        <div className="text-sm font-medium text-devr-elements-textPrimary">{problem.title}</div>
        <div className="max-w-xs text-xs text-devr-elements-textSecondary">{problem.detail}</div>
        {problem.link ? (
          <a
            href={problem.link.url}
            target="_blank"
            rel="noreferrer"
            className="text-xs text-accent-500 hover:underline"
          >
            {problem.link.label}
          </a>
        ) : null}
      </div>
    );
  }

  const held = hasFiles || building || run || install ? describeSandbox(sandbox) : null;
  const { title, detail, spinner } = held ?? describeBoot(status, retrying);

  const icon = spinner
    ? 'i-svg-spinners:90-ring-with-bg text-2xl text-devr-elements-textSecondary'
    : sandbox?.kind === 'paused'
      ? 'i-ph:pause-circle text-3xl text-devr-elements-textTertiary'
      : sandbox?.kind === 'failed' || status.kind === 'failed'
        ? 'i-ph:warning-circle text-3xl text-devr-elements-textTertiary'
        : 'i-ph:app-window text-3xl text-devr-elements-textTertiary';

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex h-full w-full flex-col items-center justify-center gap-3 bg-devr-elements-background-depth-1 px-6 text-center"
    >
      <span className={icon} aria-hidden="true" />
      <div className="text-sm font-medium text-devr-elements-textPrimary">{title}</div>
      <div className="max-w-xs text-xs text-devr-elements-textSecondary">{detail}</div>
      {held?.action ? (
        <button
          type="button"
          onClick={() =>
            void sandboxControls
              .get()
              ?.resume()
              .catch(() => undefined)
          }
          className="mt-1 h-8 rounded-md bg-accent-500 px-3 text-xs font-medium text-onaccent"
        >
          {held.action}
        </button>
      ) : null}
    </div>
  );
}
