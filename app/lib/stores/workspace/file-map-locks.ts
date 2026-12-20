/*
 * Lock flags on the in-memory file map.
 *
 * The saved locks (app/lib/persistence/file-locks.ts) are the source of truth;
 * these helpers mirror them onto the entries the file tree and the editor read.
 * Every helper is pure: it returns a patch or a new map and never touches a store.
 */
import type { FileMap } from '~/lib/common/file-tree';
import type { FileLock } from '~/lib/persistence/file-locks';

type Entry = NonNullable<FileMap[string]>;

/** True when `candidate` sits somewhere below `folder` (not the folder itself). */
export function isBelow(candidate: string, folder: string) {
  const base = folder.replace(/\/+$/, '');
  return candidate.startsWith(`${base}/`);
}

/** True when `candidate` is `folder` or sits below it. */
export function isAtOrBelow(candidate: string, folder: string) {
  return candidate === folder.replace(/\/+$/, '') || isBelow(candidate, folder);
}

function sameLock(entry: Entry, isLocked: boolean, lockedByFolder: string | undefined) {
  return Boolean(entry.isLocked) === isLocked && entry.lockedByFolder === lockedByFolder;
}

function withLock(entry: Entry, isLocked: boolean, lockedByFolder: string | undefined): Entry {
  if (entry.type === 'folder') {
    return lockedByFolder === undefined ? { type: 'folder', isLocked } : { type: 'folder', isLocked, lockedByFolder };
  }

  return { ...entry, isLocked, lockedByFolder };
}

/**
 * Entries that change when `folder` is locked: the folder itself, plus
 * everything inside it, marked as locked by that folder.
 */
export function folderLockPatch(files: FileMap, folder: string, onlyChanges = false): FileMap {
  const patch: FileMap = {};
  const own = files[folder];

  if (own?.type === 'folder' && !(onlyChanges && sameLock(own, true, undefined))) {
    patch[folder] = withLock(own, true, undefined);
  }

  for (const [entryPath, entry] of Object.entries(files)) {
    if (!entry || !isBelow(entryPath, folder)) {
      continue;
    }

    if (onlyChanges && sameLock(entry, true, folder)) {
      continue;
    }

    patch[entryPath] = withLock(entry, true, folder);
  }

  return patch;
}

/**
 * Entries that change when `folder` is unlocked: the folder itself, plus the
 * entries inside it whose lock came from that folder. Entries locked on their
 * own, or by another folder, keep their lock.
 */
export function folderUnlockPatch(files: FileMap, folder: string): FileMap {
  const patch: FileMap = {};
  const own = files[folder];

  if (own?.type === 'folder') {
    patch[folder] = withLock(own, false, undefined);
  }

  for (const [entryPath, entry] of Object.entries(files)) {
    if (entry && entry.lockedByFolder === folder && isBelow(entryPath, folder)) {
      patch[entryPath] = withLock(entry, false, undefined);
    }
  }

  return patch;
}

/**
 * Marks every entry covered by `locks`. Only adds locks; an entry that is
 * already marked the same way is left alone. Returns undefined when nothing
 * changes, so callers can skip publishing an identical map.
 */
export function applySavedLocks(files: FileMap, locks: readonly FileLock[]): FileMap | undefined {
  let patch: FileMap = {};

  for (const lock of locks) {
    if (lock.isFolder) {
      continue;
    }

    const entry = files[lock.path];

    if (entry?.type === 'file' && !entry.isLocked) {
      patch[lock.path] = withLock(entry, true, entry.lockedByFolder);
    }
  }

  for (const lock of locks) {
    if (lock.isFolder && files[lock.path]?.type === 'folder') {
      patch = { ...patch, ...folderLockPatch({ ...files, ...patch }, lock.path, true) };
    }
  }

  return Object.keys(patch).length > 0 ? { ...files, ...patch } : undefined;
}

/** Removes every lock flag. Returns undefined when no entry was locked. */
export function withoutLockFlags(files: FileMap): FileMap | undefined {
  const patch: FileMap = {};

  for (const [entryPath, entry] of Object.entries(files)) {
    if (entry?.isLocked) {
      patch[entryPath] = withLock(entry, false, undefined);
    }
  }

  return Object.keys(patch).length > 0 ? { ...files, ...patch } : undefined;
}
