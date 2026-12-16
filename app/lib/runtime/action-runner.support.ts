/*
 * Pure rules behind the action runner: where a file action may write, which
 * shell commands get a small safety repair before they run, how a failed
 * command is explained, and the status an action ends in. Nothing here
 * touches the runtime, so every rule is tested on its own.
 */
import { path } from '~/utils/path';

/** A command that ran and failed; `header` and `output` become the alert. */
export class CommandFailure extends Error {
  readonly header: string;
  readonly output: string;

  constructor(header: string, output: string) {
    super(`${header}\n\n${output}`);
    this.name = 'CommandFailure';
    this.header = header;
    this.output = output;
  }
}

/** Where a file action writes, relative to the project root and absolute in the runtime. */
export interface WriteTarget {
  relative: string;
  absolute: string;

  /** The folder to create first; undefined for a file at the project root. */
  folder?: string;
}

/** Refuses a missing path and anything that is not strictly inside the project. */
export function resolveWriteTarget(workdir: string, filePath: string | undefined): WriteTarget {
  if (!filePath) {
    throw new Error('Cannot write file: the action has no filePath');
  }

  const relative = path.isAbsolute(filePath) ? path.relative(workdir, filePath) : path.normalize(filePath);

  if (
    relative === '' ||
    relative === '.' ||
    relative === '..' ||
    relative.startsWith('../') ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`Cannot write file outside the project directory: ${filePath}`);
  }

  const folder = path.dirname(relative).replace(/\/+$/, '');

  return { relative, absolute: path.join(workdir, relative), folder: folder === '.' ? undefined : folder };
}

/** A path the runner may look up in the project, or undefined when it lies outside it. */
export function probePath(workdir: string, target: string): string | undefined {
  if (!path.isAbsolute(target)) {
    return path.normalize(target);
  }

  const relative = path.relative(workdir, target);

  if (relative === '') {
    return '.';
  }

  return relative.startsWith('..') || path.isAbsolute(relative) ? undefined : relative;
}

/*
 * Commands the model often writes for a state it assumes: removing files that
 * are already gone, or entering a folder it has not created yet. Only plain
 * forms are repaired; anything with quoting, pipes or substitution runs as is.
 */
export type CommandRepair =
  { kind: 'remove'; targets: string[]; rest: string } | { kind: 'enter'; directory: string; rest: string };

const SHELL_SYNTAX = /[;|&<>`$'"\\(){}*?]/;

export function findCommandRepair(command: string): CommandRepair | undefined {
  const trimmed = command.trim();

  const removal = /^rm\s+(.+)$/.exec(trimmed);

  if (removal && !SHELL_SYNTAX.test(removal[1])) {
    const words = removal[1].split(/\s+/);
    const flags = words.filter((word) => word.startsWith('-'));
    const targets = words.filter((word) => !word.startsWith('-'));
    const forced = flags.some((flag) => flag === '--force' || (!flag.startsWith('--') && flag.includes('f')));

    return forced || targets.length === 0 ? undefined : { kind: 'remove', targets, rest: removal[1] };
  }

  const entry = /^cd\s+(\S+)\s*(?:&&\s*(.*))?$/.exec(trimmed);

  if (entry && !SHELL_SYNTAX.test(entry[1]) && !entry[1].startsWith('~') && entry[1] !== '-') {
    return { kind: 'enter', directory: entry[1], rest: entry[2]?.trim() ?? '' };
  }

  return undefined;
}

/** The command to run once the repair applies (some targets or the folder are missing). */
export function applyCommandRepair(repair: CommandRepair): string {
  if (repair.kind === 'remove') {
    return `rm -f ${repair.rest}`;
  }

  const enter = `mkdir -p ${repair.directory} && cd ${repair.directory}`;

  return repair.rest ? `${enter} && ${repair.rest}` : enter;
}

type Explainer = (command: string, output: string) => string;

const commandName = (command: string) => command.split(/\s+/)[0];

/*
 * Recognisable shell failures, keyed by the title the alert shows. The first
 * whose pattern appears in the output wins, so the narrow "rm" case sits
 * ahead of the general missing-path case.
 */
const KNOWN_FAILURES: Record<string, [pattern: RegExp, explain: Explainer]> = {
  'File Not Found': [
    /cannot remove.*No such file or directory/,
    (_command, output) =>
      `The file '${/'([^']+)'/.exec(output)?.[1] ?? 'file'}' does not exist, so it cannot be removed.\n\n` +
      "Suggestion: check the files with 'ls', or use 'rm -f' to ignore missing files.",
  ],
  'File or Directory Not Found': [
    /No such file or directory/,
    (command) => {
      const missingDir = /^cd\s+(.+)/.exec(command)?.[1];

      if (!missingDir) {
        return "The file or directory does not exist.\n\nSuggestion: check the path and list the files with 'ls'.";
      }

      return `The directory '${missingDir}' does not exist.\n\nSuggestion: create it with 'mkdir -p ${missingDir}' first, or check the folders with 'ls'.`;
    },
  ],
  'Permission Denied': [
    /Permission denied/,
    (command) =>
      `Permission denied for '${commandName(command)}'.\n\nSuggestion: the file may not be executable; try 'chmod +x' on it first.`,
  ],
  'Command Not Found': [
    /command not found/,
    (command) =>
      `The command '${commandName(command)}' is not available in the project runtime.\n\nSuggestion: install it with the package manager, or use a command that is available.`,
  ],
  'Target is a Directory': [
    /Is a directory/,
    () =>
      "The target is a directory, so this operation cannot run on it.\n\nSuggestion: list its contents with 'ls', or add the right flags.",
  ],
  'File Already Exists': [
    /File exists/,
    () => "The file already exists.\n\nSuggestion: use another name, or add '-f' to overwrite it.",
  ],
};

function genericHint(command: string) {
  if (command.startsWith('npm ')) {
    return '\n\nSuggestion: run "npm install" first, or check package.json.';
  }

  if (command.startsWith('git ')) {
    return '\n\nSuggestion: check that this is a git repository and that the remote is configured.';
  }

  if (/^(ls|cat|rm|cp|mv)\b/.test(command)) {
    return '\n\nSuggestion: check the file paths and list the files with "ls".';
  }

  return '';
}

/** A short title and an explanation (with a suggestion) for a shell command that failed. */
export function explainShellFailure(
  command: string,
  exitCode?: number,
  output?: string,
): { title: string; details: string } {
  const trimmed = command.trim();
  const text = output ?? '';

  for (const [title, [pattern, explain]] of Object.entries(KNOWN_FAILURES)) {
    if (text && pattern.test(text)) {
      return { title, details: explain(trimmed, text) };
    }
  }

  return {
    title: `Command Failed (exit code: ${exitCode ?? 'unknown'})`,
    details: `Command: ${trimmed}\n\nOutput: ${text || 'No output available'}${genericHint(trimmed)}`,
  };
}

/** The status an action that finished without error ends in. */
export function finishedStatus(isStreaming: boolean, aborted: boolean): 'running' | 'aborted' | 'complete' {
  if (isStreaming) {
    return 'running';
  }

  return aborted ? 'aborted' : 'complete';
}

/** A readable reason for a failed action. */
export function failureReason(error: unknown): string {
  if (error instanceof CommandFailure) {
    return error.header;
  }

  const reason = error instanceof Error ? error.message : String(error);

  return reason || 'Action failed';
}
