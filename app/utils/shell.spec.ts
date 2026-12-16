import type { WebContainer } from '@webcontainer/api';
import fc from 'fast-check';
import { beforeEach, describe as group, expect as want, it as check, vi } from 'vitest';
import { DevrShell, newDevrShellProcess, newShellProcess } from './shell';
import { expoUrlAtom } from '~/lib/stores/qrCodeStore';
import { terminalCommandHistory } from '~/lib/stores/terminalContext';
import type { ITerminal } from '~/types/terminal';

const CTRL_C = '\x03';

/** One OSC 654 status marker as the project shell prints it. */
const osc = (what: string) => ['\x1b]654;', what, '\x07'].join('');
const PROMPT = osc('prompt');
const READY = osc('interactive');
const exited = (runner: number, typed = 0) => osc(`exit=${typed}:${runner}`);

type Responder = (keys: string, say: (text: string) => void) => void;

/** A stand-in runtime whose `/bin/jsh` is driven by `respond`. */
class ScriptedRuntime {
  readonly typed: string[] = [];
  readonly spawn = vi.fn(async (..._args: unknown[]) => {
    if (this._greet) {
      queueMicrotask(() => this.say(`jsh 1.0 ${READY}${PROMPT}`));
    }

    return this.processHandle;
  });

  #out!: ReadableStreamDefaultController<string>;
  readonly processHandle = {
    output: new ReadableStream<string>({ start: (controller) => void (this.#out = controller) }),
    input: new WritableStream<string>({
      write: (keys) => {
        this.typed.push(keys);
        this._respond(keys, this.say);
      },
    }),
    exit: new Promise<number>(() => undefined),
    kill: vi.fn(),
    resize: vi.fn(),
  };

  constructor(
    private _respond: Responder,
    private _greet = true,
  ) {}

  say = (text: string) => this.#out.enqueue(text);
  hangUp = () => this.#out.close();

  get asWebContainer() {
    return { spawn: this.spawn } as unknown as WebContainer;
  }
}

/** An xterm-like screen: `input` is delivered to the data listeners like keystrokes. */
class Screen implements ITerminal {
  cols?: number = 120;
  rows?: number = 40;
  readonly painted: string[] = [];
  #listeners = new Set<(data: string) => void>();

  reset = vi.fn();
  write = (data: string) => void this.painted.push(data);
  onData = (listener: (data: string) => void) => void this.#listeners.add(listener);
  input = (data: string) => this.#listeners.forEach((listener) => listener(data));
}

/** ^C gives a prompt; anything in `table` prints its canned reply. */
const fromTable =
  (table: Record<string, string>): Responder =>
  (keys, say) => {
    if (keys === CTRL_C) {
      say(PROMPT);
      return;
    }

    if (Object.hasOwn(table, keys)) {
      say(table[keys]);
    }
  };

async function bootShell(respond: Responder) {
  const runtime = new ScriptedRuntime(respond);
  const screen = new Screen();
  const shell = newDevrShellProcess();
  await shell.init(runtime.asWebContainer, screen);

  return { shell, screen, runtime };
}

/** A shell holding a stubbed screen and a fake running command, for stop(). */
function shellWithRunningCommand(sessionId: string, finished?: Promise<void>) {
  const shell = new DevrShell();
  const keys = vi.fn();
  const abort = vi.fn<() => void>();
  vi.spyOn(shell, 'terminal', 'get').mockReturnValue({ input: keys } as unknown as ITerminal);
  shell.executionState.set({ sessionId, active: true, abort, executionPrms: finished });

  return { shell, keys, abort };
}

beforeEach(() => {
  expoUrlAtom.set(null);
  terminalCommandHistory.set([]);
});

group('starting the build shell', () => {
  check('spawns jsh in OSC mode sized to the screen, quiet env, and resolves ready()', async () => {
    const { shell, screen, runtime } = await bootShell(() => undefined);

    await want(shell.ready()).resolves.toBeUndefined();
    want(runtime.spawn).toHaveBeenCalledOnce();

    const [binary, args, options] = runtime.spawn.mock.calls[0] as [string, string[], Record<string, any>];
    want(binary).toBe('/bin/jsh');
    want(args).toStrictEqual(['--osc']);
    want(options.terminal).toStrictEqual({ cols: 120, rows: 40 });
    want(options.env.NO_UPDATE_NOTIFIER).toBe('1');
    want(options.env.BROWSERSLIST_IGNORE_OLD_DATA).toBe('1');

    want(shell.terminal).toBe(screen);
    want(shell.process).toBe(runtime.processHandle);
    want(screen.painted.join('')).toContain('jsh 1.0');
  });

  check('an unattached shell runs nothing', async () => {
    const lonely = new DevrShell();

    want(await lonely.executeCommand('any', 'echo hi')).toBeUndefined();
    want(await lonely.waitTillOscCode('prompt')).toStrictEqual({ output: '', exitCode: 0 });
  });

  check('drops keystrokes until the interactive marker has fully arrived, even split in two', async () => {
    const runtime = new ScriptedRuntime(() => undefined, false);
    const screen = new Screen();
    const booting = new DevrShell().init(runtime.asWebContainer, screen);

    await vi.waitFor(() => want(runtime.spawn).toHaveBeenCalled());
    await new Promise<void>((settle) => queueMicrotask(settle));

    screen.input('too soon');
    runtime.say(READY.slice(0, 7));
    screen.input('still too soon');
    runtime.say(READY.slice(7));
    await booting;
    screen.input('ok now');

    await vi.waitFor(() => want(runtime.typed).toStrictEqual(['ok now']));
  });
});

group('running build commands', () => {
  check('clears the line, waits for a prompt, types the trimmed command and returns tidy output', async () => {
    const { shell, runtime } = await bootShell(
      fromTable({ 'pnpm build\n': `\x1b[1;34mdone in 2s\x1b[0m\r\n${exited(0)}${PROMPT}` }),
    );

    const outcome = await shell.executeCommand('turn-1', '\tpnpm build \n');

    want(outcome).toStrictEqual({ output: 'done in 2s', exitCode: 0 });
    want(runtime.typed).toStrictEqual([CTRL_C, 'pnpm build\n']);
    want(shell.executionState.get()).toStrictEqual({ sessionId: 'turn-1', active: false });

    const [entry] = terminalCommandHistory.get();
    want(entry.terminalName).toBe('Devr Terminal');
    want(entry.command).toBe('\tpnpm build \n');
    want(entry.output).toBe('done in 2s');
    want(entry.exitCode).toBe(0);
  });

  check('reads the runner status from the second field of the exit marker', async () => {
    const { shell } = await bootShell(fromTable({ 'vitest\n': `3 tests failed\n${exited(1, 9)}${PROMPT}` }));

    want(await shell.executeCommand('turn-2', 'vitest')).toStrictEqual({ output: '3 tests failed', exitCode: 1 });
  });

  check('copes with the reply arriving in arbitrary slices (property)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 1, max: 20 }), { minLength: 1, maxLength: 8 }),
        fc.integer({ min: 0, max: 255 }),
        async (slices, status) => {
          const { shell, runtime } = await bootShell((keys, say) => {
            const text = keys === CTRL_C ? PROMPT : `result\n${osc('start')}${exited(status)}${PROMPT}`;

            let at = 0;

            for (let n = 0; at < text.length; n++) {
              const size = slices[n % slices.length];
              say(text.substring(at, at + size));
              at += size;
            }
          });

          try {
            want(await shell.executeCommand('p', 'make all')).toStrictEqual({ output: 'result', exitCode: status });
            want((await shell.waitTillOscCode('prompt')).output).toBe(PROMPT);
          } finally {
            runtime.hangUp();
          }
        },
      ),
      { numRuns: 25 },
    );
  });

  check(
    'interrupts a long-running server before the next command, even if its exit and prompt come together',
    async () => {
      let serverUp = false;

      const onAbort = vi.fn();

      const { shell, runtime } = await bootShell((keys, say) => {
        if (keys === CTRL_C) {
          say(serverUp ? `^C${exited(130)}${PROMPT}` : PROMPT);
          serverUp = false;

          return;
        }

        if (keys === 'vite\n') {
          serverUp = true;
          say('listening on :5173\n');
        }

        if (keys === 'pnpm add zod\n') {
          say(`+ zod\n${exited(0)}${PROMPT}`);
        }
      });

      const server = shell.executeCommand('turn', 'vite', onAbort);
      await vi.waitFor(() => want(shell.executionState.get()?.active).toBe(true));

      want(await shell.executeCommand('turn', 'pnpm add zod')).toStrictEqual({ output: '+ zod', exitCode: 0 });
      want((await server)?.exitCode).toBe(130);
      want(onAbort).toHaveBeenCalledTimes(1);
      want(runtime.typed.filter((keys) => keys === 'vite\n').length).toBe(1);
      want(runtime.typed.filter((keys) => keys === 'pnpm add zod\n').length).toBe(1);
    },
  );

  check('skips a command cancelled while the previous one was being stopped', async () => {
    const cancel = new AbortController();

    let serverUp = false;

    const { shell, runtime } = await bootShell((keys, say) => {
      if (keys === CTRL_C) {
        if (serverUp) {
          cancel.abort();
          say(exited(130));
        }

        serverUp = false;
        say(PROMPT);
      } else if (keys === 'vite\n') {
        serverUp = true;
      }
    });

    const server = shell.executeCommand('first', 'vite');
    await vi.waitFor(() => want(shell.executionState.get()?.active).toBe(true));

    want(await shell.executeCommand('second', 'pnpm i', undefined, cancel.signal)).toBeUndefined();
    await server;
    want(runtime.typed.includes('pnpm i\n')).toBe(false);
  });

  check('does nothing at all for an already-cancelled command', async () => {
    const { shell, runtime } = await bootShell(fromTable({}));

    want(await shell.executeCommand('x', 'ls', undefined, AbortSignal.abort())).toBeUndefined();
    want(runtime.typed).toHaveLength(0);
  });

  check('hands back the partial output when the shell process ends mid-command', async () => {
    const { shell, runtime } = await bootShell(fromTable({ 'node server.js\n': 'booting\n' }));

    const running = shell.executeCommand('x', 'node server.js');
    await vi.waitFor(() => want(shell.executionState.get()?.active).toBe(true));
    runtime.hangUp();

    want(await running).toStrictEqual({ output: 'booting', exitCode: 0 });
  });

  check('publishes an Expo dev URL even when it is printed in pieces', async () => {
    const { runtime } = await bootShell(() => undefined);

    runtime.say('Metro bundler at exp://10.0.0');
    runtime.say('.7:19000 ready\n');

    await vi.waitFor(() => want(expoUrlAtom.get()).toBe('exp://10.0.0.7:19000'));
  });
});

group('stopping the running command', () => {
  check('aborts it, sends ^C and resolves only after the command has finished', async () => {
    const exit = Promise.withResolvers<void>();
    const { shell, keys, abort } = shellWithRunningCommand('turn-9', exit.promise);

    let done = false;

    const stopping = shell.stop().then(() => void (done = true));
    await new Promise<void>((settle) => queueMicrotask(settle));

    want(abort).toHaveBeenCalledTimes(1);
    want(keys).toHaveBeenCalledWith(CTRL_C);
    want(done).toBe(false);

    exit.resolve();
    await stopping;
    want(done).toBe(true);
  });

  check('is a no-op when idle', async () => {
    const idle = new DevrShell();

    await want(idle.stop()).resolves.toBeUndefined();
    await want(idle.stop('whatever')).resolves.toBeUndefined();
  });

  check('leaves a command started by a different session running', async () => {
    const { shell, keys, abort } = shellWithRunningCommand('theirs');

    await shell.stop('mine');

    want(keys).not.toHaveBeenCalled();
    want(abort).not.toHaveBeenCalled();
    want(shell.executionState.get()?.active).toBe(true);
  });
});

group('extra terminal tabs', () => {
  check('records what was typed, its cleaned output and the typed-command status', async () => {
    const runtime = new ScriptedRuntime((keys, say) => {
      if (keys === '\r') {
        say(`\r\nls: missing: No such file\r\n${exited(0, 2)}${PROMPT}`);
      }
    });

    const screen = new Screen();

    want(await newShellProcess(runtime.asWebContainer, screen, 'Tab 3')).toBe(runtime.processHandle);

    screen.input('ls missing');
    screen.input('\r');

    await vi.waitFor(() => want(terminalCommandHistory.get()).toHaveLength(1));

    const [entry] = terminalCommandHistory.get();
    want(entry).toMatchObject({ terminalName: 'Tab 3', command: 'ls missing', exitCode: 2 });
    want(entry.output).toBe('ls: missing: No such file');
    want(runtime.typed).toStrictEqual(['ls missing', '\r']);
  });

  check('falls back to 80x15 before the screen has a size, and names the tab "Terminal"', async () => {
    const runtime = new ScriptedRuntime((keys, say) => {
      if (keys.endsWith('\r')) {
        say(`hi\r\n${exited(0, 0)}${PROMPT}`);
      }
    });

    const screen = new Screen();
    screen.cols = undefined;
    screen.rows = undefined;

    await newShellProcess(runtime.asWebContainer, screen);

    const options = runtime.spawn.mock.calls[0][2] as { terminal: unknown };
    want(options.terminal).toStrictEqual({ cols: 80, rows: 15 });

    screen.input('echo hi\r');
    await vi.waitFor(() => want(terminalCommandHistory.get()[0]?.terminalName).toBe('Terminal'));
  });
});
