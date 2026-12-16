/*
 * Pure helpers behind the project tools: path resolution, listings, related
 * files, command output buffering and the shape of tool results. Nothing here
 * touches the workbench, the project runtime or the network, so every rule can be
 * tested on its own.
 */
import { WORK_DIR as PROJECT_ROOT } from '~/utils/constants';
import { path } from '~/utils/path';

/** A resolved project location: relative to the project root, and absolute in the container. */
export interface ProjectLocation {
  relative: string;
  absolute: string;
}

/** The one thing the rules need from a workbench entry: is it a file or a folder. */
export type ProjectEntryLike = { type: 'file' | 'folder' };

export type ProjectEntries = Readonly<Record<string, ProjectEntryLike | undefined>>;

const ROOT_PREFIX = PROJECT_ROOT + '/';

const BAD_SEGMENTS: ReadonlySet<string> = new Set(['', '.', '..']);

/** Strips the project root from an absolute path; undefined means it points elsewhere. */
function underRoot(absolute: string): string | undefined {
  if (absolute === PROJECT_ROOT || absolute === ROOT_PREFIX) {
    return '';
  }

  return absolute.startsWith(ROOT_PREFIX) ? absolute.slice(ROOT_PREFIX.length) : undefined;
}

/**
 * Turn a model-supplied path into a project location. Relative paths and
 * absolute paths inside the project are both accepted; anything that escapes
 * the project is refused. The root itself is only valid when `allowRoot` is set.
 */
export function resolveProjectPath(input: unknown, allowRoot = false): ProjectLocation {
  const given = typeof input === 'string' ? input.trim() : '';

  if (!given || given.includes('\0')) {
    throw new Error('A non-empty project-relative path is required.');
  }

  const escapes = `Path must stay inside the project: ${input}`;
  const invalid = `Invalid project path: ${input}`;
  const normalised = path.normalize(given.replaceAll('\\', '/'));
  const inside = path.isAbsolute(normalised) ? underRoot(normalised) : normalised;

  if (inside === undefined || inside === '..' || inside.startsWith('../')) {
    throw new Error(escapes);
  }

  const relative = inside.replace(/^(\.\/)+/, '').replace(/\/+$/, '');

  if (relative === '' || relative === '.') {
    if (!allowRoot) {
      throw new Error(invalid);
    }

    return { relative: '.', absolute: PROJECT_ROOT };
  }

  if (relative.split('/').some((segment) => BAD_SEGMENTS.has(segment))) {
    throw new Error(invalid);
  }

  return { relative, absolute: ROOT_PREFIX + relative };
}

/** The project-relative form of an absolute container path, or undefined when it lies outside the project. */
export function toProjectRelative(absolute: string): string | undefined {
  return absolute.startsWith(ROOT_PREFIX) ? absolute.slice(ROOT_PREFIX.length) : undefined;
}

/** Generated dependency trees are never listed, searched or created by the model. */
export function isDependencyPath(relative: string): boolean {
  return relative.split('/').includes('node_modules');
}

export const DEPENDENCY_DISCOVERY_NOTE =
  'node_modules is generated, so listings and searches leave it out. For dependency details read package.json or the lockfile.';

export const NODE_MODULES_CREATE_MESSAGE =
  'The package manager creates node_modules. Install project dependencies with project_run_command and purpose "install".';

export const MISSING_NPM_METADATA_MESSAGE =
  'npm’s generated install metadata is absent. Read the project package.json or its root package-lock.json for dependency information.';

export const MISSING_PATCH_TARGET_MESSAGE =
  'The target file does not exist. Create it with project_write_file and supply the complete file as content.';

/** npm writes this file under node_modules; the model sometimes asks for it before an install. */
export function isNpmInstallMetadata(relative: string): boolean {
  return relative === 'node_modules/.package-lock.json' || relative.endsWith('/node_modules/.package-lock.json');
}

/**
 * Entries under a directory prefix ('.' for the root), in store order, without
 * dependency trees. The prefix matches whole path segments, so `src` lists
 * `src/App.tsx` but not `srcset/x`.
 */
export function listProjectEntries(entries: ProjectEntries, prefix: string, limit: number) {
  const scoped = prefix === '.' || prefix === '' ? undefined : prefix;
  const matches: Array<{ path: string; type: ProjectEntryLike['type'] }> = [];

  for (const [absolute, entry] of Object.entries(entries)) {
    const relative = entry ? toProjectRelative(absolute) : undefined;

    if (!entry || relative === undefined || isDependencyPath(relative)) {
      continue;
    }

    if (scoped && relative !== scoped && !relative.startsWith(`${scoped}/`)) {
      continue;
    }

    matches.push({ path: relative, type: entry.type });
  }

  return { entries: matches.slice(0, limit), truncated: matches.length > limit };
}

function fileStem(relative: string): string {
  const name = path.basename(relative);
  return name.slice(0, name.length - path.extname(name).length);
}

const SAME_STEM = 'same filename stem';
const SAME_DIRECTORY = 'same directory';

/**
 * Files related to `source` (project-relative) by sharing its directory or its
 * filename stem (case-insensitive). A shared stem outranks a shared directory;
 * ties are ordered by path.
 */
export function findRelatedFiles(entries: ProjectEntries, source: string, limit: number) {
  const directory = path.dirname(source);
  const stem = fileStem(source).toLowerCase();

  const ranked = Object.entries(entries)
    .flatMap(([absolute, entry]) => {
      const relative = entry?.type === 'file' ? toProjectRelative(absolute) : undefined;

      if (relative === undefined || relative === source || isDependencyPath(relative)) {
        return [];
      }

      // A shared stem is the stronger hint (worth 2); a shared folder adds 1.
      const signals: Array<[string, number]> = [];

      if (path.dirname(relative) === directory) {
        signals.push([SAME_DIRECTORY, 1]);
      }

      if (stem && fileStem(relative).toLowerCase() === stem) {
        signals.push([SAME_STEM, 2]);
      }

      const score = signals.reduce((sum, [, weight]) => sum + weight, 0);
      const reasons = signals.map(([reason]) => reason);

      return signals.length ? [{ path: relative, reasons, score }] : [];
    })
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));

  return {
    related: ranked.slice(0, limit).map(({ path: relatedPath, reasons }) => ({ path: relatedPath, reasons })),
    truncated: ranked.length > limit,
  };
}

/** Leading `cd <project root> &&` is noise when comparing dev server commands. */
export function normalizeRunCommand(command: string): string {
  const root = PROJECT_ROOT.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const leadingCd = new RegExp(`^cd\\s+(?:${root}|'${root}'|"${root}")/?\\s*&&\\s*`);

  return command.trim().replace(leadingCd, '');
}

export const OUTPUT_TRUNCATION_MARKER = '[earlier output truncated]\n';

/** The retained tail of a command's combined output. */
export interface OutputBuffer {
  tail: string;
  truncated: boolean;
}

/** Append a chunk, keeping at most `maxChars` characters once the marker is added. */
export function appendOutput(buffer: OutputBuffer, chunk: string, maxChars: number): OutputBuffer {
  const joined = buffer.tail + chunk;
  const truncated = buffer.truncated || joined.length > maxChars;

  return {
    tail: truncated ? joined.slice(-(maxChars - OUTPUT_TRUNCATION_MARKER.length)) : joined,
    truncated,
  };
}

export function renderOutput(buffer: OutputBuffer): string {
  return buffer.truncated ? `${OUTPUT_TRUNCATION_MARKER}${buffer.tail}` : buffer.tail;
}

/** The error a finished command reports, or undefined when it succeeded or is still running. */
export function describeExit(command: string, exitCode: number | undefined, output: string): string | undefined {
  if (exitCode === undefined || exitCode === 0) {
    return undefined;
  }

  if (exitCode === 127) {
    const missing = /command not found:\s*([\w./@-]+)/i.exec(output)?.[1];

    if (missing) {
      return `Command not found: ${missing} (exit code 127). If it is a project dependency, finish installing dependencies and retry ${command}.`;
    }
  }

  return `Command exited with code ${exitCode}.`;
}

export function isNotFoundError(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT') {
    return true;
  }

  return error instanceof Error && error.message.includes('ENOENT');
}

const MAX_ERROR_CHARS = 4000;

/** A readable message for anything thrown, including the runtime's plain-object errors. */
export function errorText(error: unknown): string {
  let message: string;

  if (typeof error === 'object' && error !== null) {
    const { message: raw, code } = error as { message?: unknown; code?: unknown };

    if (typeof raw === 'string') {
      message = raw;
    } else if (typeof code === 'string') {
      message = code;
    } else {
      message = String(error);
    }
  } else {
    message = String(error);
  }

  return message.slice(0, MAX_ERROR_CHARS);
}

/** One text block for the transcript; MCP results carry a list of these. */
const textBlock = (text: string) => [{ text, type: 'text' as const }];

/** A tool answer: JSON text for the model plus the same data, structured, for the UI. */
export const toolSuccess = (data: unknown) => {
  const structuredContent = data as Record<string, unknown>;
  return { content: textBlock(JSON.stringify(data)), structuredContent };
};

/** A refused tool call; `details`, when given, travel as structured content beside the error text. */
export const toolFailure = (error: unknown, details?: Record<string, unknown>) => {
  const message = errorText(error);
  const extra = details && { structuredContent: { ...details, error: message } };

  return { isError: true as const, content: textBlock(message), ...extra };
};

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/** What a dev server or a check must do about the project's installs before it starts. */
export type InstallGateVerdict =
  { kind: 'clear' } | { kind: 'wait'; installId: string } | { kind: 'failed'; installId: string; exitCode: number };

export interface InstallLike {
  purpose: string;
  exitCode?: number;
}

/**
 * Decides the install gate from the known commands. An install this command
 * already waited for (`awaited`) and that exited non-zero fails the command; a
 * running install must be waited for; otherwise the command may start. An
 * install that failed before this command arrived does not hold it: the model
 * has already been told about that one.
 */
export function installGateVerdict(
  commands: Iterable<readonly [string, InstallLike]>,
  awaited: ReadonlySet<string>,
): InstallGateVerdict {
  let running: string | undefined;

  for (const [id, record] of commands) {
    if (record.purpose !== 'install') {
      continue;
    }

    const { exitCode } = record;

    if (exitCode === undefined) {
      running ??= id;
    } else if (exitCode !== 0 && awaited.has(id)) {
      return { kind: 'failed', installId: id, exitCode };
    }
  }

  return running === undefined ? { kind: 'clear' } : { kind: 'wait', installId: running };
}
