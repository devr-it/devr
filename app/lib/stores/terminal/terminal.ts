import { atom, type WritableAtom } from 'nanostores';
import type { ProjectProcess, ProjectRuntime } from '~/lib/devr-runtime/types';
import type { ITerminal } from '~/types/terminal';
import { newDevrShellProcess, newShellProcess } from '~/utils/shell';

/** Wraps text in the terminal's bold red and back to normal. */
const inRed = (text: string) => `\u001b[1;31m${text}\u001b[0m`;

function report(screen: ITerminal, name: string, cause: unknown) {
  const details = (cause as { message?: unknown } | null)?.message ?? cause;
  screen.write(inRed(`Failed to spawn ${name}\n\n`) + String(details));
}

function stop(process: ProjectProcess) {
  try {
    process.kill();
  } catch (error) {
    console.warn('Could not stop the shell process:', error);
  }
}

type Session = { process?: ProjectProcess };
export class TerminalStore {
  readonly devrTerminal = newDevrShellProcess();
  readonly showTerminal: WritableAtom<boolean> = import.meta.hot?.data.showTerminal ?? atom(false);
  readonly #sessions = new Map<ITerminal, Session>();
  #backlog = '';
  #ready = false;
  #attachment = 0;

  constructor(private readonly _runtime: Promise<ProjectRuntime>) {
    if (import.meta.hot) {
      import.meta.hot.data.showTerminal = this.showTerminal;
    }
  }

  toggleTerminal(visible = !this.showTerminal.get()) {
    this.showTerminal.set(visible);
  }

  writeToDevrTerminal(data: string) {
    const screen = this.devrTerminal.terminal;

    if (this.#ready && screen) {
      screen.write(data);
    } else {
      this.#backlog = (this.#backlog + data).slice(-64000);
    }
  }

  async attachDevrTerminal(screen: ITerminal) {
    const token = ++this.#attachment;
    this.#ready = false;

    try {
      const runtime = await this._runtime;

      if (token !== this.#attachment) {
        return;
      }

      await this.devrTerminal.init(runtime, screen);

      if (token !== this.#attachment) {
        return;
      }

      if (this.#backlog) {
        screen.write(this.#backlog);
      }

      this.#backlog = '';
      this.#ready = true;
    } catch (error) {
      if (token === this.#attachment) {
        report(screen, 'devr shell', error);
      }
    }
  }

  async attachTerminal(screen: ITerminal, title = 'Terminal') {
    if (this.#sessions.has(screen)) {
      return;
    }

    const session: Session = {};
    this.#sessions.set(screen, session);

    try {
      const runtime = await this._runtime;

      if (this.#sessions.get(screen) !== session) {
        return;
      }

      const child = await newShellProcess(runtime, screen, title);

      // The tab can close and reopen while spawn is pending.
      if (this.#sessions.get(screen) !== session) {
        stop(child);
      } else {
        session.process = child;
      }
    } catch (error) {
      if (this.#sessions.get(screen) !== session) {
        return;
      }

      this.#sessions.delete(screen);
      report(screen, 'shell', error);
    }
  }

  onTerminalResize(cols: number, rows: number) {
    for (const session of this.#sessions.values()) {
      session.process?.resize({ cols, rows });
    }
  }

  async detachTerminal(screen: ITerminal) {
    const session = this.#sessions.get(screen);
    this.#sessions.delete(screen);

    if (session?.process) {
      stop(session.process);
    }
  }
}
