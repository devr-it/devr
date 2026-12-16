import { stopIfCancelled, type BridgeScope, type ToolResult, type ToolServer } from './projectMcp.scope';
import { projectToolDefinitions as tools } from './projectMcp.shared';
import * as rules from './projectMcp.support';
import type { ProjectProcess as Spawned } from '~/lib/devr-runtime/types';
import { projectRuntime as runtimeReady } from '~/lib/project-runtime';
import { markWorkspaceUsed as noteRuntimeUse } from '~/lib/project-runtime/workspace-usage';
import { noteProcessExit, noteProcessOutput, noteProcessStarted, noteProcessStopped } from '~/lib/stores/dev-server';
import { workbenchStore as workbench } from '~/lib/stores/workbench';

/*
 * The command tools: run a command, poll its output, stop it. Commands are
 * spawned in the project's runtime, their combined output is kept (the newest
 * part) and mirrored to the Devr terminal log, and a dev server or check that
 * arrives while dependencies are installing waits for the install first.
 */

/*
 * How long a command call waits before it answers. Every "still running"
 * answer costs the model a round trip, so checks, installs and one-off
 * commands answer when they exit and a dev server once its preview is up.
 * Slower ones answer "running" when the time is up and are polled.
 */
export const COMMAND_WAIT_MS = {
  run: 20_000,
  test: 90_000,
  install: 90_000,
  other: 60_000,

  /** A later output request, which the model asked for deliberately. */
  poll: 30_000,
};

export type Purpose = Exclude<keyof typeof COMMAND_WAIT_MS, 'poll'>;

/** Combined output kept per command (its newest part). */
const KEPT_OUTPUT_CHARS = 32_000;

/** Commands remembered per bridge; finished ones are dropped first. */
const MAX_TRACKED = 50;

const TOO_MANY_PROCESSES = 'Too many project processes are active. Stop one and retry.';

/** How long a dev server or check arriving during an install waits for it. */
const INSTALL_WAIT_MS = 90_000;

/** How long an output poll of a dev server waits for its preview. */
const DEV_SERVER_POLL_MS = 1000;

/** How long a stop waits for the process to exit. */
const STOP_WAIT_MS = 1500;

const INSTALL_FAILED =
  'Dependency installation failed before this command could start. Inspect the install output and fix it before retrying.';

const STILL_INSTALLING =
  'This command has not started. Poll installProcessId with project_get_process_output, then retry this command after the install exits with code 0.';

export interface Job {
  command: string;
  purpose: Purpose;
  handle: Spawned;
  buffer: rules.OutputBuffer;
  exitCode?: number;

  /** Settles once all output has been read; `fullyRead` flips at the same moment. */
  drained: Promise<void>;
  fullyRead: boolean;
}

const hasLivePreview = (list: ReadonlyArray<{ ready: boolean }>) => list.some((preview) => preview.ready);

/** Settles after `ms`; `cancel` clears the timer. */
function timer(ms: number) {
  let id: ReturnType<typeof setTimeout> | undefined;

  const done = new Promise<void>((resolve) => (id = setTimeout(resolve, ms)));

  return { done, cancel: () => clearTimeout(id) };
}

/** Settles when `signal` aborts; `cancel` stops listening. */
function aborted(signal: AbortSignal) {
  let cancel = () => undefined as void;

  const done = signal.aborted
    ? Promise.resolve()
    : new Promise<void>((settle) => {
        const onAbort = () => settle();
        signal.addEventListener('abort', onAbort, { once: true });
        cancel = () => signal.removeEventListener('abort', onAbort);
      });

  return { done, cancel: () => cancel() };
}

/** Settles once a preview is served; `cancel` stops listening. */
function previewServed() {
  if (hasLivePreview(workbench.previews.get())) {
    return { done: Promise.resolve(), cancel: () => undefined };
  }

  let stop = () => undefined as void;

  const done = new Promise<void>((resolve) => {
    stop = workbench.previews.listen((list) => {
      if (hasLivePreview(list)) {
        resolve();
      }
    });
  });

  return { done, cancel: () => stop() };
}

/**
 * Waits until the job exits and its output is read, `ms` passes, any of the
 * signals aborts, or (with `untilPreview`) a preview is served.
 */
async function waitOn(
  job: Job,
  ms: number,
  options: { untilPreview?: boolean; signals?: Array<AbortSignal | undefined> },
) {
  const exited = job.handle.exit.then(
    (code) => {
      job.exitCode = code;
      return job.drained;
    },
    () => job.drained,
  );

  const watchers = [timer(ms)];

  if (options.untilPreview) {
    watchers.push(previewServed());
  }

  for (const signal of options.signals ?? []) {
    if (signal) {
      watchers.push(aborted(signal));
    }
  }

  try {
    await Promise.race([exited, ...watchers.map((watcher) => watcher.done)]);
  } finally {
    for (const watcher of watchers) {
      watcher.cancel();
    }
  }
}

function reply(processId: string, job: Job, reused = false) {
  const output = rules.renderOutput(job.buffer);
  const error = rules.describeExit(job.command, job.exitCode, output);

  const { command, purpose, exitCode } = job;
  const payload: Record<string, unknown> = { processId, command, purpose, output };

  payload.status = exitCode === undefined ? 'running' : 'exited';
  payload.exitCode = exitCode;
  payload.outputStream = 'combined' as const;
  payload.truncated = job.buffer.truncated;
  payload.previewReady = hasLivePreview(workbench.previews.get());

  if (reused) {
    payload.reused = true;
  }

  if (error) {
    Object.assign(payload, { isError: true, error });
  }

  const success = rules.toolSuccess(payload);

  return error ? { ...success, isError: true as const } : success;
}

function freshId(taken: Map<string, unknown>) {
  for (;;) {
    const candidate = `p-${crypto.randomUUID().slice(0, 8)}`;

    if (!taken.has(candidate)) {
      return candidate;
    }
  }
}

/** Answer for a processId this bridge never handed out. */
function noSuchProcess(id: string) {
  const hint = 'Copy the exact processId from the project_run_command result.';
  return rules.toolFailure(new Error(`Unknown process: ${id}. ${hint}`));
}

type Decision =
  | { kind: 'started'; processId: string; reused: boolean }
  | { kind: 'answered'; result: ToolResult }
  | { kind: 'wait'; installId: string };

/** Registers the command tools and returns a function that stops every process this bridge started. */
export function registerCommandTools(server: ToolServer, scope: BridgeScope) {
  const jobs = new Map<string, Job>();

  const stopAll = () => {
    for (const job of jobs.values()) {
      if (job.exitCode !== undefined) {
        continue;
      }

      try {
        job.handle.kill();
      } catch {
        // Already gone.
      }
    }

    jobs.clear();
  };

  /** Drops finished jobs until there is room for one more, or refuses. */
  const reserveSlot = () => {
    while (jobs.size >= MAX_TRACKED) {
      const finished = [...jobs].find(([, job]) => job.exitCode !== undefined && job.fullyRead);

      if (!finished) {
        throw new Error(TOO_MANY_PROCESSES);
      }

      jobs.delete(finished[0]);
    }
  };

  const spawn = async (command: string, purpose: Purpose, signal: AbortSignal) => {
    const runtime = await runtimeReady;
    stopIfCancelled(signal);
    scope.ensureLive();

    // The working directory defaults to the project root; an absolute cwd fails with ENOENT.
    noteRuntimeUse(runtime);

    // A dev server is marked as one, so the sandbox can start it again after a pause.
    const handle = await (purpose === 'run'
      ? runtime.spawn('/bin/jsh', ['-c', command], { purpose })
      : runtime.spawn('/bin/jsh', ['-c', command]));

    try {
      stopIfCancelled(signal);
      scope.ensureLive();
    } catch (failure) {
      handle.kill();
      throw failure;
    }

    const processId = freshId(jobs);

    // The terminal log only opens when the person asks for it.
    workbench.writeToDevrTerminal(`\r\n$ ${command}\r\n`);

    const job: Job = {
      command,
      purpose,
      handle,
      buffer: { tail: '', truncated: false },
      drained: Promise.resolve(),
      fullyRead: false,
    };

    const keep = (text: string) => {
      job.buffer = rules.appendOutput(job.buffer, text, KEPT_OUTPUT_CHARS);
    };

    const sink = new WritableStream<string>({
      write(chunk) {
        keep(chunk);

        // Matched by process id, so it only ever reaches the project that started it.
        noteProcessOutput(processId, chunk);

        if (scope.live()) {
          workbench.writeToDevrTerminal(chunk);
        }
      },
    });

    job.drained = handle.output
      .pipeTo(sink)
      .catch((failure: unknown) => keep(`\n[output stream error: ${String(failure)}]`))
      .finally(() => {
        job.fullyRead = true;
      });

    jobs.set(processId, job);

    if (purpose === 'run' || purpose === 'install') {
      noteProcessStarted({ processId, command, purpose, startedAt: Date.now() });
    }

    handle.exit.then(
      async (code) => {
        job.exitCode = code;
        await job.drained;

        // Also once this bridge is out of date: the preview would show "Installing…" forever.
        noteProcessExit(processId, code);
        scope.echo(`\r\n[Command exited with code ${code}]\r\n`);
      },
      () => {
        job.exitCode = -1;
        noteProcessExit(processId, -1);
      },
    );

    return processId;
  };

  /** A dev server already running the same command, if any. */
  const runningServerFor = (command: string) => {
    const wanted = rules.normalizeRunCommand(command);

    for (const [processId, job] of jobs) {
      const sameServer = job.purpose === 'run' && rules.normalizeRunCommand(job.command) === wanted;

      if (sameServer && job.exitCode === undefined) {
        return processId;
      }
    }

    return undefined;
  };

  /*
   * Decided inside the project mutation queue. The install wait itself happens
   * outside the queue, so file tools keep going meanwhile; afterwards the
   * command queues again and the gate is decided afresh.
   */
  const decide = async (
    command: string,
    purpose: Purpose,
    awaited: ReadonlySet<string>,
    cancel: AbortSignal,
  ): Promise<Decision> => {
    stopIfCancelled(cancel);
    scope.ensureLive();

    const devServer = purpose === 'run';
    const reusable = devServer ? runningServerFor(command) : undefined;

    if (reusable) {
      return { kind: 'started', processId: reusable, reused: true };
    }

    const gated = devServer || purpose === 'test';

    if (gated) {
      const verdict = rules.installGateVerdict(jobs, awaited);

      if (verdict.kind === 'wait') {
        return { kind: 'wait', installId: verdict.installId };
      }

      if (verdict.kind === 'failed') {
        const details = { command, purpose, installProcessId: verdict.installId };
        return { kind: 'answered', result: rules.toolFailure(new Error(INSTALL_FAILED), details) };
      }
    }

    reserveSlot();

    const processId = await spawn(command, purpose, cancel);

    return { kind: 'started', processId, reused: false };
  };

  /** Waits (outside the queue) for an install; returns an answer when the wait ran out first. */
  const awaitInstall = async (
    installId: string,
    command: string,
    purpose: Purpose,
    deadline: number,
    cancel: AbortSignal,
  ) => {
    const install = jobs.get(installId);
    const left = Math.max(0, deadline - Date.now());

    if (install) {
      await waitOn(install, left, { signals: [cancel, scope.retired] });
    }

    stopIfCancelled(cancel);
    scope.ensureLive();

    const stillInstalling = install !== undefined && install.exitCode === undefined;

    return stillInstalling
      ? (rules.toolSuccess({
          command,
          purpose,
          status: 'waiting-for-install',
          installProcessId: installId,
          note: STILL_INSTALLING,
        }) as ToolResult)
      : undefined;
  };

  const runTool = tools.project_run_command;

  server.registerTool('project_run_command', runTool, async ({ command, purpose = 'other' }, { signal }) => {
    try {
      const deadline = Date.now() + INSTALL_WAIT_MS;
      const awaited = new Set<string>();

      let decision: Decision;

      for (;;) {
        decision = await workbench.queueProjectMutation(() => decide(command, purpose, awaited, signal));

        if (decision.kind !== 'wait') {
          break;
        }

        awaited.add(decision.installId);

        const gaveUp = await awaitInstall(decision.installId, command, purpose, deadline, signal);

        if (gaveUp) {
          decision = { kind: 'answered', result: gaveUp };
          break;
        }
      }

      if (decision.kind === 'answered') {
        return decision.result;
      }

      const job = jobs.get(decision.processId)!;
      await waitOn(job, COMMAND_WAIT_MS[purpose], { untilPreview: purpose === 'run', signals: [signal] });
      scope.ensureLive();

      return reply(decision.processId, job, decision.reused);
    } catch (failure) {
      const result = rules.toolFailure(failure);
      scope.echo(`\r\n[Command failed: ${result.content[0].text}]\r\n`);

      return result;
    }
  });

  const outputTool = tools.project_get_process_output;

  server.registerTool('project_get_process_output', outputTool, async ({ processId }, { signal }) => {
    const job = jobs.get(processId);

    if (!job) {
      return noSuchProcess(processId);
    }

    try {
      const devServer = job.purpose === 'run';
      await waitOn(job, devServer ? DEV_SERVER_POLL_MS : COMMAND_WAIT_MS.poll, {
        untilPreview: devServer,
        signals: [signal],
      });
      scope.ensureLive();

      return reply(processId, job);
    } catch (failure) {
      return rules.toolFailure(failure);
    }
  });

  server.registerTool('project_stop_process', tools.project_stop_process, async ({ processId }) => {
    const job = jobs.get(processId);

    if (!job) {
      return noSuchProcess(processId);
    }

    if (job.exitCode === undefined) {
      noteProcessStopped(processId);

      try {
        job.handle.kill();
      } catch {
        // It may have exited between the check and the kill.
      }
    }

    const grace = timer(STOP_WAIT_MS);

    const ended = job.handle.exit.then(
      () => job.drained,
      () => job.drained,
    );

    try {
      await Promise.race([ended, grace.done]);
    } finally {
      grace.cancel();
    }

    return rules.toolSuccess({ processId, stopped: true, command: job.command, purpose: job.purpose });
  });

  return stopAll;
}
