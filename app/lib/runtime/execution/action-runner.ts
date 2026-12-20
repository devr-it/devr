/*
 * Carries out the actions inside one artifact (<devrArtifact>/<devrAction>):
 * writing files, running shell commands, and launching a dev server. Such
 * artifacts arrive from imports (git clone, zip, folder, starter templates),
 * from chats saved by older releases, and from models that emit tags rather
 * than tool calls.
 *
 * Actions run one at a time, in the order runAction was called. Each goes
 * pending -> running -> complete | failed | aborted, and `actions` is the map
 * the chat renders. Both runtimes (in-browser and Devr Sandboxes) use this
 * same code through the shared file system API and the Devr terminal shell.
 *
 * A start action keeps running as a dev server, so it does not block the
 * line: the following action only waits a short settle period for it.
 */
import { atom, map as mapStore, type MapStore } from 'nanostores';
import * as support from './action-runner.support';
import type { ProjectRuntime as Runtime } from '~/lib/devr-runtime/types';
import { isFileLocked } from '~/lib/persistence/file-locks';
import { markWorkspaceUsed as noteRuntimeInUse } from '~/lib/project-runtime/workspace-usage';
import type { ActionCallbackData as ParsedAction } from '~/lib/runtime/transcript/markup-decoder';
import type { ActionAlert, DevrAction } from '~/types/actions';
import { createScopedLogger } from '~/utils/logger';
import type { DevrShell } from '~/utils/shell';

const log = createScopedLogger('ActionRunner');

/** How long the next action waits for a start action to get going. */
const DEV_SERVER_SETTLE_MS = 2000;

type Phase = 'pending' | 'running' | 'complete' | 'aborted' | 'failed';

type Tracked = DevrAction & {
  executed: boolean;
  abort: () => void;
  abortSignal: AbortSignal;
};

/** An action as the chat sees it: its definition plus where it is in its life. */
export type ActionState =
  (Tracked & { status: Exclude<Phase, 'failed'> }) | (Tracked & { status: 'failed'; error: string });

type Change =
  | { status?: Exclude<Phase, 'failed'>; executed?: boolean; abort?: () => void }
  | { status: 'failed'; error: string; executed?: boolean; abort?: () => void };

type ShellAction = Extract<ActionState, { type: 'shell' }>;
type StartAction = Extract<ActionState, { type: 'start' }>;
type FileAction = Extract<ActionState, { type: 'file' }>;

async function waitForStartup(lifetime: Promise<void>, signal: AbortSignal) {
  if (signal.aborted) {
    return;
  }

  let release!: () => void;

  const settled = new Promise<void>((resolve) => {
    release = resolve;
  });

  const timer = setTimeout(release, DEV_SERVER_SETTLE_MS);
  signal.addEventListener('abort', release, { once: true });

  try {
    await Promise.race([lifetime, settled]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', release);
  }
}

export class ActionRunner {
  readonly #runtime: Promise<Runtime>;
  readonly #terminal: () => DevrShell;

  /** Completion of the most recently queued action; each new one is chained after it. */
  #queueEnd: Promise<void> = Promise.resolve();

  /** Identifies this runner's commands in the terminal. */
  runnerId = atom(String(Date.now()));
  actions: MapStore<Record<string, ActionState>> = mapStore({});

  constructor(
    runtime: Promise<Runtime>,
    terminal: () => DevrShell,
    public onAlert?: (alert: ActionAlert) => void,
  ) {
    this.#runtime = runtime;
    this.#terminal = terminal;
  }

  /* ---------- queueing ---------- */

  /** Records the action as pending. It turns to running when everything queued before it has finished. */
  addAction(data: ParsedAction) {
    const id = data.actionId;

    if (this.#state(id)) {
      return;
    }

    const cancel = new AbortController();

    this.actions.setKey(id, {
      ...data.action,
      status: 'pending',
      executed: false,
      abortSignal: cancel.signal,
      abort: () => {
        cancel.abort();
        this.#patch(id, { status: 'aborted' });
      },
    });

    void this.#queueEnd.then(() => {
      if (!cancel.signal.aborted && this.#state(id)?.status === 'pending') {
        this.#patch(id, { status: 'running' });
      }
    });
  }

  abortAllActions() {
    for (const [id, tracked] of Object.entries(this.actions.get())) {
      if (tracked.status !== 'pending' && tracked.status !== 'running') {
        continue;
      }

      log.debug(`[${tracked.type}] aborting ${id}`);
      tracked.abort();
    }
  }

  /**
   * Queues the action behind every action run before it and resolves when it
   * is done. A streamed sample (`isStreaming`) writes the file so far; only the
   * final run completes it. Failures are reported through the action's state.
   */
  async runAction(data: ParsedAction, isStreaming = false) {
    const id = data.actionId;
    const known = this.#state(id);

    if (known === undefined) {
      throw new Error(`No build action is registered under ${id}.`);
    }

    const finished = known.executed || known.status === 'aborted' || known.abortSignal.aborted;

    if (finished || (isStreaming && known.type !== 'file')) {
      return;
    }

    this.actions.setKey(id, { ...known, ...data.action, executed: !isStreaming } as ActionState);

    this.#queueEnd = this.#queueEnd
      .then(() => this.#perform(id, isStreaming))
      .catch((failure: unknown) => log.error('Action failed unexpectedly', failure));

    await this.#queueEnd;
  }

  /* ---------- running ---------- */

  async #perform(id: string, isStreaming: boolean) {
    const tracked = this.#state(id);

    if (!tracked || tracked.abortSignal.aborted) {
      return;
    }

    this.#patch(id, { status: 'running' });

    try {
      if (tracked.type === 'start') {
        // Settles early; the server's own outcome is recorded later by #startDevServer.
        await this.#startDevServer(id, tracked);
        return;
      }

      if (tracked.type === 'file') {
        await this.#applyFile(tracked);
      } else if (tracked.type === 'shell') {
        await this.#applyShell(tracked);
      }

      this.#patch(id, { status: support.finishedStatus(isStreaming, tracked.abortSignal.aborted) });
    } catch (failure) {
      this.#recordFailure(id, tracked, failure, 'Command Failed');
    }
  }

  /** Marks the action failed and, when a command failed, raises an alert. An aborted action stays aborted. */
  #recordFailure(id: string, tracked: ActionState, failure: unknown, alertTitle: string) {
    if (tracked.abortSignal.aborted) {
      return;
    }

    this.#patch(id, { status: 'failed', error: support.failureReason(failure) });
    log.error(`[${tracked.type}] action failed`, failure);

    if (failure instanceof support.CommandFailure) {
      this.onAlert?.({ type: 'error', title: alertTitle, description: failure.header, content: failure.output });
    }
  }

  async #applyFile(file: FileAction) {
    const runtime = await this.#runtime;
    const { absolute, relative, folder } = support.resolveWriteTarget(runtime.workdir, file.filePath);
    const lock = isFileLocked(absolute);

    if (lock.locked) {
      const holder = lock.lockedBy && lock.lockedBy !== absolute ? ` by ${lock.lockedBy}` : '';
      throw new Error(`File is locked${holder}: ${relative}`);
    }

    noteRuntimeInUse(runtime);

    if (folder) {
      await runtime.fs.mkdir(folder, { recursive: true });
    }

    await runtime.fs.writeFile(relative, file.content);
    log.debug(`File written ${relative}`);
  }

  /** The Devr terminal shell once it accepts input. */
  async #openShell(): Promise<DevrShell> {
    const terminal = this.#terminal();
    await terminal.ready();

    if (terminal.terminal && terminal.process) {
      return terminal;
    }

    throw new Error('The Devr terminal is not available');
  }

  /** Runs `command` for `tracked` in the terminal; undefined when the action was aborted along the way. */
  async #runInTerminal(tracked: ShellAction | StartAction, command: () => Promise<string>) {
    const cancelled = () => tracked.abortSignal.aborted;

    if (cancelled()) {
      return undefined;
    }

    const terminal = await this.#openShell();

    if (cancelled()) {
      return undefined;
    }

    const line = await command();

    if (cancelled()) {
      return undefined;
    }

    const outcome = await terminal.run(this.runnerId.get(), line, {
      onAbort: tracked.abort,
      signal: tracked.abortSignal,
    });

    return cancelled() ? undefined : { line, outcome };
  }

  async #applyShell(shellAction: ShellAction) {
    const ran = await this.#runInTerminal(shellAction, () => this.#withMissingTargetsRepaired(shellAction.content));

    if (!ran) {
      return;
    }

    const { line, outcome } = ran;
    log.debug(`shell exited with ${outcome?.exitCode}`);

    if (outcome?.exitCode !== 0) {
      const explained = support.explainShellFailure(line, outcome?.exitCode, outcome?.output);
      throw new support.CommandFailure(explained.title, explained.details);
    }
  }

  /**
   * Launches the dev server without blocking the line for its lifetime. The
   * next action waits until the server exits or fails, the action is aborted,
   * or the settle period ends, so two start actions never race each other.
   */
  async #startDevServer(id: string, start: StartAction) {
    const lifetime = this.#serve(start).then(
      () => {
        if (!start.abortSignal.aborted) {
          this.#patch(id, { status: 'complete' });
        }
      },
      (failure: unknown) => this.#recordFailure(id, start, failure, 'Dev Server Failed'),
    );

    await waitForStartup(lifetime, start.abortSignal);
  }

  async #serve(start: StartAction) {
    const ran = await this.#runInTerminal(start, async () => start.content);

    if (!ran) {
      return;
    }

    log.debug(`start exited with ${ran.outcome?.exitCode}`);

    if (ran.outcome?.exitCode !== 0) {
      throw new support.CommandFailure('Failed To Start Application', ran.outcome?.output || 'No Output Available');
    }
  }

  /** A command whose files or folder are missing gets the safe repair the support module suggests. */
  async #withMissingTargetsRepaired(command: string): Promise<string> {
    const repair = support.findCommandRepair(command);

    if (!repair) {
      return command;
    }

    try {
      const runtime = await this.#runtime;

      const present = async (target: string, kind: 'file' | 'folder') => {
        const inside = support.probePath(runtime.workdir, target);

        // Paths outside the project are left exactly as written.
        if (inside === undefined) {
          return true;
        }

        return (kind === 'file' ? runtime.fs.readFile(inside) : runtime.fs.readdir(inside)).then(
          () => true,
          () => false,
        );
      };

      let somethingMissing: boolean;

      if (repair.kind === 'remove') {
        const found = await Promise.all(repair.targets.map((target) => present(target, 'file')));
        somethingMissing = found.some((exists) => !exists);
      } else {
        somethingMissing = !(await present(repair.directory, 'folder'));
      }

      if (!somethingMissing) {
        return command;
      }

      const repaired = support.applyCommandRepair(repair);
      log.debug(`Repaired command: ${command} -> ${repaired}`);

      return repaired;
    } catch (failure) {
      log.debug('Could not check the command targets', failure);
      return command;
    }
  }

  /* ---------- state ---------- */

  #state(id: string): ActionState | undefined {
    return this.actions.get()[id];
  }

  #patch(id: string, change: Change) {
    const current = this.#state(id);

    if (current !== undefined) {
      this.actions.setKey(id, { ...current, ...change } as ActionState);
    }
  }
}
