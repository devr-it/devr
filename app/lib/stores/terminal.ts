import * as nano from 'nanostores';
import type * as Runtime from '~/lib/devr-runtime/types';
import type { ITerminal as Screen } from '~/types/terminal';
import { newDevrShellProcess, newShellProcess } from '~/utils/shell';
import * as ansi from '~/utils/terminal';

/** Most recent output kept for the agent's shell while no terminal is on screen yet. */
const BUFFER_LIMIT = 64_000;

interface OpenShell {
  terminal: Screen;
  process: Runtime.ProjectProcess;
}

function describeFailure(what: string, error: unknown): string {
  const detail = error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? error);
  return ansi.coloredText.red(`Failed to spawn ${what}\n\n`) + detail;
}

/**
 * Owns the shells shown in the workbench: the agent's own shell (one per
 * session) and any number of user shells opened from the tabs.
 */
export class TerminalStore {
  #container: Promise<Runtime.ProjectRuntime>;
  #userShells: OpenShell[] = [];
  #agentShell = newDevrShellProcess();
  #buffered = '';
  #agentShellLive = false;

  /* The log panel starts closed; people care about the app first. Kept across hot reloads. */
  showTerminal: nano.WritableAtom<boolean> = import.meta.hot?.data.showTerminal ?? nano.atom(false);

  constructor(container: Promise<Runtime.ProjectRuntime>) {
    this.#container = container;
    Object.assign(import.meta.hot?.data ?? {}, { showTerminal: this.showTerminal });
  }

  /** The agent's own shell. */
  get devrTerminal(): ReturnType<typeof newDevrShellProcess> {
    return this.#agentShell;
  }

  /** Opens or closes the log panel; flips it when no value is given. */
  toggleTerminal(value?: boolean): void {
    const next = value ?? !this.showTerminal.get();
    this.showTerminal.set(next);
  }

  /** Output for the agent's shell; held back until its terminal exists (tools may run first). */
  writeToDevrTerminal(data: string) {
    const target = this.#agentShell.terminal;

    if (!target || !this.#agentShellLive) {
      this.#buffered = (this.#buffered + data).slice(-BUFFER_LIMIT);
      return;
    }

    target.write(data);
  }

  async attachDevrTerminal(terminal: Screen) {
    this.#agentShellLive = false;

    try {
      await this.#agentShell.init(await this.#container, terminal);
    } catch (error) {
      terminal.write(describeFailure('devr shell', error));
      return;
    }

    if (this.#buffered) {
      terminal.write(this.#buffered);
      this.#buffered = '';
    }

    this.#agentShellLive = true;
  }

  async attachTerminal(terminal: Screen, title = 'Terminal'): Promise<void> {
    try {
      const process = await newShellProcess(await this.#container, terminal, title);
      this.#userShells.push({ terminal, process });
    } catch (error) {
      terminal.write(describeFailure('shell', error));
    }
  }

  /** User shells follow the size of the terminal panel. */
  onTerminalResize(cols: number, rows: number): void {
    this.#userShells.forEach((shell) => shell.process.resize({ cols, rows }));
  }

  async detachTerminal(terminal: Screen): Promise<void> {
    const at = this.#userShells.findIndex((shell) => shell.terminal === terminal);

    if (at < 0) {
      return;
    }

    const [shell] = this.#userShells.splice(at, 1);

    try {
      shell.process.kill();
    } catch (error) {
      console.warn('Could not stop the shell process:', error);
    }
  }
}
