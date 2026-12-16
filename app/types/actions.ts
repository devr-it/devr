import type { Change } from 'diff';

/*
 * Actions the model writes inside a <devrArtifact>: a file to write, a shell
 * command to run once, or the long-running command that starts the app.
 */

export type ActionType = 'file' | 'shell';

/** What every action carries: the file body or the command line. */
export interface BaseAction {
  content: string;
}

export type FileAction = BaseAction & { type: 'file'; filePath: string };
export type ShellAction = BaseAction & { type: 'shell' };
export type StartAction = BaseAction & { type: 'start' };

export type DevrAction = FileAction | ShellAction | StartAction;

export type DevrActionData = DevrAction | BaseAction;

/** The heading and explanation every alert card shows. */
interface AlertCopy {
  title: string;
  description: string;
}

/** A problem found while the app runs, offered to the person as "ask Devr to fix". */
export type ActionAlert = AlertCopy & {
  type: string;
  content: string;

  /** Where it came from: the terminal output or the running preview. */
  source?: 'terminal' | 'preview';
};

/** Why a model call failed, shown as a card in the chat. */
export type LlmErrorAlertType = AlertCopy & {
  type: 'error' | 'warning';
  content?: string;
  provider?: string;
  errorType?: 'authentication' | 'rate_limit' | 'quota' | 'notice' | 'setup' | 'network' | 'unknown';

  /** A next step shown as a button (the server's notice may name one). */
  action?: { label: string; href: string };

  /** A notice from the server: the sentence and icon it asks for. */
  summary?: string;
  icon?: string;
};

/** One file's edits since it was first loaded, used by the diff view. */
export type FileHistory = {
  originalContent: string;
  lastModified: number;
  changes: Change[];
  versions: Array<{ timestamp: number; content: string }>;

  /** Who made the latest change. */
  changeSource?: 'user' | 'auto-save' | 'external';
};
