import { useStore } from '@nanostores/react';
import { useEffect, useRef, useState } from 'react';
import { runtimeUnavailable } from '~/lib/project-runtime';
import { currentBuildTask, devProcesses } from '~/lib/stores/dev-server';
import { qaDataBusy } from '~/lib/stores/qa';
import { workbenchStore } from '~/lib/stores/workbench';
import { bootStatus, describeBoot, shouldRetryBoot } from '~/lib/team/preview-boot';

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

/*
 * Restarts a dev server once when it has had 45 seconds without serving, or
 * crashed. A process is retried at most once, and the retry never gets a retry
 * of its own. While the app check has stopped the server on purpose, nothing
 * is restarted.
 */
function useStartupRetry(previewReady: boolean, now: number) {
  const { run, install } = useStore(devProcesses);
  const checkHoldsServer = useStore(qaDataBusy);
  const alreadyRetried = useRef(new Set<string>());
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    if (checkHoldsServer) {
      if (run && run.exitCode !== undefined) {
        alreadyRetried.current.add(run.processId);
      }

      return;
    }

    if (retrying || !run) {
      return;
    }

    if (!shouldRetryBoot({ previewReady, run, install, retried: alreadyRetried.current, now })) {
      return;
    }

    const stuck = run;
    alreadyRetried.current.add(stuck.processId);
    setRetrying(true);

    void (async () => {
      try {
        const { callProjectMcpTool } = await import('~/lib/runtime/projectMcp');

        if (stuck.exitCode === undefined) {
          await callProjectMcpTool('project_stop_process', { processId: stuck.processId });
        }

        const started = await callProjectMcpTool('project_run_command', { command: stuck.command, purpose: 'run' });
        const processId = (started.structuredContent as { processId?: unknown } | undefined)?.processId;

        if (typeof processId === 'string') {
          alreadyRetried.current.add(processId);
        }
      } catch {
        // The status line keeps showing the server's own output, which says why.
      } finally {
        setRetrying(false);
      }
    })();
  }, [previewReady, run, install, now, retrying, checkHoldsServer]);

  return { run, install, retrying };
}

/** What the preview area says before the app is serving: building, installing, starting, failed, or empty. */
export function PreviewWaiting({ building, hasFiles }: { building: boolean; hasFiles: boolean }) {
  const previews = useStore(workbenchStore.previews);
  const currentTask = useStore(currentBuildTask);
  const previewReady = previews.some((preview) => preview.ready);
  const now = useClock(!previewReady);
  const { run, install, retrying } = useStartupRetry(previewReady, now);

  const noRuntime = useStore(runtimeUnavailable);
  const status = bootStatus({ previewReady, building, hasFiles, run, install, currentTask, now });

  if (noRuntime) {
    return (
      <div
        role="status"
        className="flex h-full w-full flex-col items-center justify-center gap-3 bg-devr-elements-background-depth-1 px-6 text-center"
      >
        <span className="i-ph:plugs text-3xl text-devr-elements-textTertiary" aria-hidden="true" />
        <div className="text-sm font-medium text-devr-elements-textPrimary">Previews aren’t set up here</div>
        <div className="max-w-xs text-xs text-devr-elements-textSecondary">
          Projects run in Devr Sandboxes. Sign in to open this project’s preview.
        </div>
      </div>
    );
  }

  const { title, detail, spinner } = describeBoot(status, retrying);

  const icon = spinner
    ? 'i-svg-spinners:90-ring-with-bg text-2xl text-devr-elements-textSecondary'
    : status.kind === 'failed'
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
    </div>
  );
}
