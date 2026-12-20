/*
 * What the preview says while the app is not showing yet, and when to give the
 * dev server a second try. Pure, so the watchdog's decisions are easy to test:
 * the preview never shows a spinner without saying what is happening.
 */

import type { SandboxState } from '~/lib/devr-runtime/runtime';

/** How long a started dev server may take before the preview explains and starts it again. */
export const BOOT_WATCHDOG_MS = 45_000;

/** How soon a crashed dev server is started again the first time. */
const CRASH_RETRY_MS = 2_000;

/** The longest wait between two tries, and the factor each try waits longer by. */
const MOST_RETRY_MS = 5 * 60_000;
const RETRY_GROWTH = 2;

export interface BootProcess {
  processId: string;
  command: string;
  purpose: 'run' | 'install';
  startedAt: number;
  output: string;
  exitCode?: number;

  /** Someone (or the AI) stopped it on purpose: it stays stopped. */
  stopped?: boolean;
}

export type BootStatus =
  | { kind: 'live' }
  | { kind: 'idle' }
  | { kind: 'building'; task?: string }
  | { kind: 'installing'; line?: string }
  | { kind: 'starting'; line?: string; slow: boolean }
  | { kind: 'failed'; line: string };

const MAX_LINE = 160;

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;

function cleanLines(output: string): string[] {
  return output
    .replace(ANSI, '')
    .split(/\r?\n|\r/)
    .map((line) => line.replace(/[\u0000-\u001f]/g, '').trim())
    .filter((line) => line.length > 0 && !/^[\s|/\\\-–—.·•⠁-⣿]+$/.test(line));
}

function shorten(line: string): string {
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line;
}

/** The newest readable line of a process's output. */
export function lastLine(output: string): string | undefined {
  const line = cleanLines(output).at(-1);
  return line ? shorten(line) : undefined;
}

/** The line that best says why a process failed: the last error-looking line, else the last line. */
export function failureLine(output: string): string | undefined {
  const lines = cleanLines(output);

  const error = lines.findLast((line) =>
    /\b(error|failed|cannot|can't|not found|missing|ERR!|exception)\b/i.test(line),
  );

  const line = error ?? lines.at(-1);

  return line ? shorten(line) : undefined;
}

export function bootStatus(options: {
  previewReady: boolean;
  building: boolean;
  hasFiles: boolean;
  run?: BootProcess;
  install?: BootProcess;
  currentTask?: string;
  now: number;
}): BootStatus {
  const { previewReady, building, hasFiles, run, install, currentTask, now } = options;

  if (previewReady) {
    return { kind: 'live' };
  }

  // An install that started after the current dev server is what the app is waiting for.
  const installCurrent = install && (!run || install.startedAt >= run.startedAt);

  if (installCurrent && install.exitCode === undefined) {
    return { kind: 'installing', line: lastLine(install.output) };
  }

  if (installCurrent && install.exitCode !== 0) {
    return {
      kind: 'failed',
      line: failureLine(install.output) ?? `Installing what the app needs stopped with code ${install.exitCode}.`,
    };
  }

  if (run) {
    if (run.exitCode !== undefined) {
      return {
        kind: 'failed',
        line:
          failureLine(run.output) ??
          (run.stopped
            ? 'The app was stopped.'
            : run.exitCode === 0
              ? 'The app stopped on its own.'
              : `The app stopped with code ${run.exitCode}.`),
      };
    }

    return { kind: 'starting', line: lastLine(run.output), slow: now - run.startedAt >= BOOT_WATCHDOG_MS };
  }

  // No dev server started yet during this build: the AI is writing the first screen.
  if (building) {
    return { kind: 'building', task: currentTask };
  }

  if (installCurrent) {
    return { kind: 'starting', line: lastLine(install.output), slow: false };
  }

  return hasFiles ? { kind: 'starting', slow: false } : { kind: 'idle' };
}

/**
 * Whether to start the dev server again: it was started BOOT_WATCHDOG_MS ago
 * (or already died), no install is running, the preview is still not live, and
 * nobody stopped it on purpose. Each of the `attempts` so far makes the next
 * one wait longer, so an app that cannot start yet is tried ever more seldom.
 */
export function shouldRetryBoot(options: {
  previewReady: boolean;
  run?: BootProcess;
  install?: BootProcess;
  attempts: number;
  now: number;
}): boolean {
  const { previewReady, run, install, attempts, now } = options;

  if (previewReady || !run || run.stopped) {
    return false;
  }

  if (install && install.exitCode === undefined) {
    return false;
  }

  const crashed = run.exitCode !== undefined && run.exitCode !== 0;

  const first = crashed ? CRASH_RETRY_MS : BOOT_WATCHDOG_MS;

  return now - run.startedAt >= Math.min(first * RETRY_GROWTH ** attempts, MOST_RETRY_MS);
}

/** What the preview says when the project's sandbox itself is not running; null when it is. */
export function describeSandbox(
  sandbox: SandboxState | null,
): { title: string; detail: string; spinner: boolean; action?: string } | null {
  switch (sandbox?.kind) {
    case 'paused':
      return {
        title: 'Paused',
        detail: 'Nobody used this project for a while, so its server was paused. Your files are safe.',
        spinner: false,
        action: 'Resume',
      };
    case 'queued':
      return {
        title: 'All preview slots are busy — you’re in line',
        detail: 'Your app opens here as soon as a slot is free.',
        spinner: true,
      };
    case 'failed':
      // No access, or signed out: another try gives the same answer, which says why.
      if (sandbox.refused) {
        return { title: 'The preview can’t be opened', detail: sandbox.message, spinner: false };
      }

      return {
        title: 'This project’s server did not start',
        detail: 'Devr keeps trying.',
        spinner: false,
        action: 'Try again now',
      };
    default:
      return null;
  }
}

/** Plain words for each boot state; a spinner always comes with a reason. */
export function describeBoot(
  status: BootStatus,
  retrying: boolean,
): { title: string; detail: string; spinner: boolean } {
  switch (status.kind) {
    case 'building':
      return {
        title: 'Building your first screen…',
        detail: status.task ?? 'The preview opens on its own as soon as the app starts.',
        spinner: true,
      };
    case 'installing':
      return {
        title: 'Installing what the app needs…',
        detail: status.line ?? 'This usually takes under a minute.',
        spinner: true,
      };
    case 'starting':
      return {
        title: retrying ? 'Starting your app again…' : status.slow ? 'Still starting your app…' : 'Starting your app…',
        detail: status.line ?? 'Installing what it needs and starting it. This takes a few seconds.',
        spinner: true,
      };
    case 'failed':
      return {
        title: retrying ? 'The app stopped. Trying again…' : 'The app did not start',
        detail: status.line,
        spinner: retrying,
      };
    case 'live':
      return { title: 'Opening your app…', detail: 'The app is running.', spinner: true };
    default:
      return {
        title: 'Your app will appear here',
        detail: 'Describe what you want in the chat and Devr builds it here.',
        spinner: false,
      };
  }
}
