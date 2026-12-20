import { atom as observable } from 'nanostores';
import * as protocol from './shell-protocol';
import type * as Runtime from '~/lib/devr-runtime/types';
import { markWorkspaceUsed as touchWorkspace } from '~/lib/project-runtime/workspace-usage';
import { expoUrlAtom as latestExpoUrl } from '~/lib/stores/preview/qrCodeStore';
import { recordTerminalCommand as rememberCommand } from '~/lib/stores/terminal/terminalContext';
import type { ITerminal as Screen } from '~/types/terminal';

export { cleanTerminalOutput } from './shell-protocol';

/*
 * Project shells. The same code serves both runtimes: the in-browser one and
 * Devr Sandboxes expose the same `spawn('/bin/jsh', ['--osc'])` call and both
 * shells announce their state with the markers parsed in ./shell-protocol.
 *
 * - `newShellProcess` backs the extra terminal tabs: the user types, and each
 *   finished command is kept in the terminal history for the chat.
 * - `DevrShell` backs the first tab, where Devr runs the commands of the build
 *   one after another and reads back their output and exit status.
 */

type Process = Runtime.ProjectProcess;

/** `signal` keeps a waiting command from starting; `onAbort` hears that a running one was interrupted. */
type StopOptions = { onAbort?: () => void; signal?: AbortSignal };

/** Keeps tool update nags (outdated browser data, new npm versions) out of the output. */
const QUIET_ENV = { BROWSERSLIST_IGNORE_OLD_DATA: '1', NO_UPDATE_NOTIFIER: '1', npm_config_update_notifier: 'false' };

/** Size used until the process is attached to a terminal that has been laid out. */
const DEFAULT_SIZE = { cols: 80, rows: 15 };

/** Long enough to hold a marker split across two chunks. */
const MARKER_LOOKBACK = 64;

/** How much unmatched output is kept while looking for an Expo URL. */
const EXPO_LOOKBACK = 2048;

const AGENT_TAB_TITLE = 'Devr Terminal';

const CTRL_C = '\x03';

async function startShell(runtime: Runtime.ProjectRuntime, screen: Screen) {
  touchWorkspace(runtime);

  const size = { cols: screen.cols ?? DEFAULT_SIZE.cols, rows: screen.rows ?? DEFAULT_SIZE.rows };

  return runtime.spawn('/bin/jsh', ['--osc'], { env: QUIET_ENV, terminal: size });
}

type ShellHooks = Partial<{
  onOutput: (chunk: string) => void;
  onKeys: (keys: string) => void;
  onEnd: () => void;
}>;

/**
 * Connects a spawned shell to a terminal: output is shown as it arrives and
 * handed to `onOutput`; keystrokes reach the shell once it is interactive.
 * Resolves when the shell first reports that it is interactive.
 */
function attach(proc: Process, screen: Screen, hooks: ShellHooks): Promise<void> {
  const keyboard = proc.input.getWriter();
  const finish = () => hooks.onEnd?.();

  let accepting = false;
  let recent = '';

  return new Promise<void>((becameInteractive) => {
    const sink = new WritableStream<string>({
      write(chunk) {
        if (!accepting) {
          recent = `${recent}${chunk}`.slice(-(MARKER_LOOKBACK + chunk.length));
          accepting = protocol.containsMarker(recent, 'interactive');

          if (accepting) {
            recent = '';
            becameInteractive();
          }
        }

        screen.write(chunk);
        hooks.onOutput?.(chunk);
      },
      close: finish,
      abort: finish,
    });

    proc.output.pipeTo(sink).catch(finish);

    screen.onData((keys) => {
      if (accepting) {
        keyboard.write(keys).catch(() => undefined);
        hooks.onKeys?.(keys);
      }
    });
  });
}

/** Starts a shell for an extra terminal tab and resolves once it accepts input. */
export async function newShellProcess(
  projectRuntime: Runtime.ProjectRuntime,
  terminal: Screen,
  terminalName = 'Terminal',
) {
  const proc = await startShell(projectRuntime, terminal);
  const line = new protocol.TypedLine();
  const commands = new protocol.CommandCapture();

  await attach(proc, terminal, {
    onKeys: (keys) => [...line.feed(keys)].forEach((entered) => commands.begin(entered)),
    onOutput: (chunk) => {
      const done = commands.push(chunk);

      if (done) {
        rememberCommand({ terminalName, ...done, output: protocol.cleanTerminalOutput(done.output) });
      }
    },
  });

  return proc;
}

/** What a finished command printed and how it exited; undefined when it never ran. */
type CommandOutcome = { output: string; exitCode: number };
export type ExecutionResult = CommandOutcome | undefined;

/** The command the agent shell is busy with, if any. */
type ExecutionState = {
  sessionId: string;
  active: boolean;
  executionPrms?: Promise<unknown>;
  abort?: () => void;
};

/** Watches shell output for an Expo development URL and publishes the latest one. */
function watchForExpoUrl() {
  let carry = '';

  return (chunk: string) => {
    carry += chunk;

    let hit = protocol.takeExpoUrl(carry);

    while (hit) {
      latestExpoUrl.set(hit.url);
      carry = hit.rest;
      hit = protocol.takeExpoUrl(carry);
    }

    carry = carry.slice(-EXPO_LOOKBACK);
  };
}

/**
 * The shell of the first terminal tab. Devr runs one command at a time in it:
 * a new command interrupts the one still running (typically a dev server),
 * waits for the prompt, then types itself in and waits for its exit marker.
 */
export class DevrShell {
  executionState = observable<ExecutionState | undefined>();

  #screen?: Screen;
  #proc?: Process;
  #log?: protocol.ShellTranscript;
  #opened = Promise.withResolvers<void>();

  /** Commands are prepared strictly in turn; running ones do not hold the queue. */
  #queue: Promise<unknown> = Promise.resolve();

  ready(): Promise<void> {
    return this.#opened.promise;
  }

  get terminal(): Screen | undefined {
    return this.#screen;
  }

  get process(): Process | undefined {
    return this.#proc;
  }

  /**
   * Starts a shell in `terminal`. Calling it again (the reset button) starts a
   * fresh shell; later commands go to the new one.
   */
  async init(projectRuntime: Runtime.ProjectRuntime, terminal: Screen) {
    this.#screen = terminal;

    const proc = await startShell(projectRuntime, terminal);
    const log = new protocol.ShellTranscript();
    const spotExpo = watchForExpoUrl();

    await attach(proc, terminal, {
      onOutput: (chunk) => {
        log.push(chunk);
        spotExpo(chunk);
      },
      onEnd: () => log.close(),
    });

    [this.#proc, this.#log] = [proc, log];

    await log.until('interactive');
    this.#opened.resolve();
  }

  /**
   * Interrupts the running command and waits for it to exit. With
   * `onlyForSession`, only a command started by that session is stopped.
   */
  async stop(onlyForSession?: string) {
    const running = this.executionState.get();
    const ours = onlyForSession === undefined || running?.sessionId === onlyForSession;

    if (!running?.active || !ours) {
      return;
    }

    running.abort?.();
    this.terminal?.input(CTRL_C);

    // Files the command watches must not be removed before it has exited.
    await running.executionPrms;
  }

  /** Runs one command after those before it and answers when it exits; undefined when it never started. */
  async run(sessionId: string, command: string, stop: StopOptions = {}): Promise<ExecutionResult> {
    if (!this.terminal || !this.process) {
      return undefined;
    }

    const launched = this.#queue.then(() => this.#launch(sessionId, command, stop));
    this.#queue = launched.catch(() => undefined);

    const running = (await launched)?.finished;
    const outcome = running && (await running);

    if (running && this.executionState.get()?.executionPrms === running) {
      this.executionState.set({ active: false, sessionId });
    }

    if (!outcome) {
      return outcome;
    }

    const output = protocol.cleanTerminalOutput(outcome.output);
    rememberCommand({ terminalName: AGENT_TAB_TITLE, command, output, exitCode: outcome.exitCode });

    return { output, exitCode: outcome.exitCode };
  }

  /**
   * Clears the shell for `command` and types it in. The wait for its exit is
   * returned wrapped, so the queue moves on while the command keeps running.
   */
  async #launch(sessionId: string, command: string, { onAbort: abort, signal }: StopOptions) {
    const cancelled = () => Boolean(signal?.aborted);

    if (cancelled()) {
      return undefined;
    }

    const earlier = this.executionState.get();

    if (earlier?.active) {
      // The outgoing command consumes its own exit marker; the prompt after it is ours.
      await this.stop(earlier.sessionId);
    } else {
      this.terminal?.input(CTRL_C);
    }

    await this.waitTillOscCode('prompt');

    if (cancelled()) {
      return undefined;
    }

    this.terminal?.input(`${command.trim()}\n`);

    const finished = this.waitTillOscCode('exit').then(({ output, exitCode }): ExecutionResult => ({
      output,
      exitCode,
    }));
    this.executionState.set({ sessionId, active: true, executionPrms: finished, abort });

    return { finished };
  }

  /** Waits for the next marker named `waitCode` in this shell's output. */
  waitTillOscCode(waitCode: string): Promise<protocol.MarkerWait> {
    return this.#log?.until(waitCode) ?? Promise.resolve({ output: '', exitCode: 0 });
  }
}

/** The shell of the first terminal tab, not started until `init`. */
export const newDevrShellProcess = () => new DevrShell();
