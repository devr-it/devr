import { atom, map } from 'nanostores';
import type { BootProcess } from '~/lib/team/preview-boot';

/*
 * The dev server and dependency install of the open project, as the preview
 * needs them: when each started, the tail of its output and how it ended.
 * Filled by the project tools (app/lib/runtime/tools/projectMcp.ts).
 */

const OUTPUT_TAIL = 4000;
const FLUSH_MS = 300;

export const devProcesses = map<{ run?: BootProcess; install?: BootProcess }>({});

/** The task the AI is on, from the task strip, for the preview to show while the first screen is built. */
export const currentBuildTask = atom<string | undefined>(undefined);

const pending = new Map<string, string>();

let timer: ReturnType<typeof setTimeout> | undefined;

function flush() {
  timer = undefined;

  for (const key of ['run', 'install'] as const) {
    const record = devProcesses.get()[key];
    const chunk = record ? pending.get(record.processId) : undefined;

    if (record && chunk) {
      devProcesses.setKey(key, { ...record, output: (record.output + chunk).slice(-OUTPUT_TAIL) });
    }
  }

  pending.clear();
}

export function noteProcessStarted(process: Omit<BootProcess, 'output' | 'exitCode'>) {
  devProcesses.setKey(process.purpose, { ...process, output: '' });
}

export function noteProcessOutput(processId: string, chunk: string) {
  const { run, install } = devProcesses.get();

  if (run?.processId !== processId && install?.processId !== processId) {
    return;
  }

  pending.set(processId, (pending.get(processId) ?? '') + chunk);
  timer ??= setTimeout(flush, FLUSH_MS);
}

export function noteProcessExit(processId: string, exitCode: number) {
  flush();

  for (const key of ['run', 'install'] as const) {
    const record = devProcesses.get()[key];

    if (record?.processId === processId) {
      devProcesses.setKey(key, { ...record, exitCode });
    }
  }
}

/** The process is being stopped on purpose, so its end is not a crash to recover from. */
export function noteProcessStopped(processId: string) {
  for (const key of ['run', 'install'] as const) {
    const record = devProcesses.get()[key];

    if (record?.processId === processId && record.exitCode === undefined) {
      devProcesses.setKey(key, { ...record, stopped: true });
    }
  }
}

/** A new project (or chat) starts with no processes. */
export function resetDevProcesses() {
  pending.clear();
  devProcesses.set({});
}
