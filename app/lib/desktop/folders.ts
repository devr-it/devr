import type { FileMap } from '~/lib/common/file-tree';
import { WORK_DIR } from '~/utils/constants';
import { shouldIncludeFile } from '~/utils/fileUtils';

/*
 * Devr desktop: "Open a folder from my computer" and "Save to my computer".
 * Pure helpers (unit tested) that map between a picked folder and a project,
 * plus the in-memory record of which folder belongs to which project.
 * The bridge itself is described in desktop/README.md and types/devr-desktop.d.ts.
 */

/** The bridge, when Devr runs inside the desktop app; null in browsers. */
export function getDesktop(win: object | undefined = globalThis.window): DevrDesktop | null {
  const bridge = (win as { devrDesktop?: Partial<DevrDesktop> } | undefined)?.devrDesktop;

  if (!bridge || bridge.isDesktop !== true || bridge.apiVersion !== 1) {
    return null;
  }

  return typeof bridge.pickFolder === 'function' && typeof bridge.writeFiles === 'function'
    ? (bridge as DevrDesktop)
    : null;
}

export function finderName(platform: DevrDesktop['platform'] | undefined) {
  return platform === 'darwin' ? 'Finder' : platform === 'win32' ? 'File Explorer' : 'your file manager';
}

/** Same limits the desktop app enforces for one writeFiles call. */
export const WRITE_LIMITS = { files: 2000, bytes: 50 * 1024 * 1024 };

/** Projects larger than this are too big to import (same as the browser folder import). */
export const IMPORT_MAX_FILES = 1000;

// Paths the desktop app refuses to write (any one of them would stop the whole save).
const BLOCKED_SEGMENTS = new Set(['node_modules', '.git']);
const UNSAFE_CHARS = /[<>:"|?*\u0000-\u001f\\]/;

export function cleanRelativePath(path: string): string | null {
  const trimmed = path.replace(/^\.\/+/, '').replace(/^\/+/, '');

  if (!trimmed || trimmed.length > 1024 || UNSAFE_CHARS.test(trimmed) || trimmed.startsWith('~')) {
    return null;
  }

  const parts = trimmed.split('/');

  if (parts.some((part) => !part || part === '.' || part === '..' || BLOCKED_SEGMENTS.has(part))) {
    return null;
  }

  return parts.join('/');
}

export interface FolderImport {
  files: { path: string; content: string }[];

  /** Left out by Devr's own rules (build output, logs, editor folders). */
  ignored: number;

  /** Left out by the desktop app: pictures and other binary files, files over 1 MB, links. */
  skipped: number;
  binary: string[];
  truncated: boolean;
}

/** What to import from a folder the desktop app read. */
export function filesForImport(result: DevrDesktopReadResult): FolderImport {
  const files: FolderImport['files'] = [];

  let ignored = 0;

  for (const file of result.files) {
    const path = cleanRelativePath(file.path);

    if (!path || !shouldIncludeFile(path)) {
      ignored++;
      continue;
    }

    files.push({ path, content: file.content });
  }

  files.sort((a, b) => a.path.localeCompare(b.path));

  return {
    files,
    ignored,
    skipped: result.skipped.length,
    binary: result.skipped.filter((entry) => entry.reason === 'binary').map((entry) => entry.path),
    truncated: result.truncated,
  };
}

export interface ProjectForDisk {
  files: { path: string; content: string }[];

  /** Pictures and other binary files are not written (the desktop bridge writes text). */
  skippedBinary: number;
  skippedOther: number;
  bytes: number;
}

/** The project's text files with paths relative to the project folder. */
export function projectFilesForDisk(fileMap: FileMap, workDir = WORK_DIR): ProjectForDisk {
  const prefix = `${workDir.replace(/\/+$/, '')}/`;
  const files: ProjectForDisk['files'] = [];

  let skippedBinary = 0;
  let skippedOther = 0;
  let bytes = 0;

  for (const [fullPath, dirent] of Object.entries(fileMap)) {
    if (!dirent || dirent.type !== 'file') {
      continue;
    }

    if (dirent.isBinary) {
      skippedBinary++;
      continue;
    }

    const path = fullPath.startsWith(prefix) ? cleanRelativePath(fullPath.slice(prefix.length)) : null;

    if (!path) {
      skippedOther++;
      continue;
    }

    files.push({ path, content: dirent.content });
    bytes += new TextEncoder().encode(dirent.content).byteLength;
  }

  files.sort((a, b) => a.path.localeCompare(b.path));

  return { files, skippedBinary, skippedOther, bytes };
}

/** Splits a save into calls the desktop app accepts. */
export function batchesForWrite<T extends { content: string }>(files: T[], limits = WRITE_LIMITS): T[][] {
  const batches: T[][] = [];

  let current: T[] = [];
  let size = 0;

  for (const file of files) {
    const bytes = new TextEncoder().encode(file.content).byteLength;

    if (current.length > 0 && (current.length >= limits.files || size + bytes > limits.bytes)) {
      batches.push(current);
      current = [];
      size = 0;
    }

    current.push(file);
    size += bytes;
  }

  if (current.length > 0) {
    batches.push(current);
  }

  return batches;
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

export function importSummary(name: string, folder: FolderImport): string {
  const notes: string[] = [];

  if (folder.skipped > 0) {
    notes.push(`left out ${plural(folder.skipped, 'picture or large file', 'pictures and large files')}`);
  }

  if (folder.truncated) {
    notes.push('the folder was too big to read completely');
  }

  return `Opened “${name}” (${plural(folder.files.length, 'file')})${notes.length ? `; ${notes.join(', ')}` : ''}.`;
}

export function saveSummary(
  name: string,
  written: number,
  project: Pick<ProjectForDisk, 'skippedBinary' | 'skippedOther'>,
) {
  const left = project.skippedBinary + project.skippedOther;
  const note = left > 0 ? ` ${plural(left, 'file')} stayed in Devr only (pictures and other non-text files).` : '';

  return `Saved ${plural(written, 'file')} to “${name}”.${note}`;
}

/* ---------- which folder belongs to which project (memory only) ---------- */

const remembered = new Map<string, DevrDesktopFolder>();

const keysOf = (keys: (string | null | undefined)[]) => keys.filter((key): key is string => Boolean(key));

/** Remembers the folder for a project under each of its ids (record id and address id). */
export function rememberFolder(keys: (string | null | undefined)[], folder: DevrDesktopFolder) {
  for (const key of keysOf(keys)) {
    remembered.set(key, folder);
  }
}

export function rememberedFolder(keys: (string | null | undefined)[]): DevrDesktopFolder | null {
  for (const key of keysOf(keys)) {
    const folder = remembered.get(key);

    if (folder) {
      return folder;
    }
  }

  return null;
}

/** Forgets a folder the desktop app no longer knows (for example after switching servers). */
export function forgetFolder(folderId: string) {
  for (const [key, folder] of remembered) {
    if (folder.id === folderId) {
      remembered.delete(key);
    }
  }
}

/** Errors from the bridge that mean the folder id is gone and a new pick is needed. */
export function isLostFolderError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /expired|unknown folder|no longer|not found|pick (the|a) folder again/i.test(message);
}
