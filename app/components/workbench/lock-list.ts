/*
 * The Locks tab: which files and folders the AI may not change, filtered and
 * selected by the person. Pure, so the panel only wires it to the store.
 */

export type LockKind = 'file' | 'folder';
export type LockFilter = 'all' | 'files' | 'folders';

export interface LockedItem {
  path: string;
  type: LockKind;
}

interface MaybeLocked {
  type: string;
  isLocked?: boolean;
}

/** Every locked entry of a file map, in path order. */
export function collectLocks(entries: Record<string, MaybeLocked | undefined>): LockedItem[] {
  const locks: LockedItem[] = [];

  for (const [path, entry] of Object.entries(entries)) {
    if (entry?.isLocked && (entry.type === 'file' || entry.type === 'folder')) {
      locks.push({ path, type: entry.type });
    }
  }

  return locks.sort((a, b) => a.path.localeCompare(b.path));
}

const KIND_FOR_FILTER: Record<LockFilter, LockKind | undefined> = {
  all: undefined,
  files: 'file',
  folders: 'folder',
};

/** The locks that match the kind filter and contain the search text (any case). */
export function visibleLocks(locks: LockedItem[], filter: LockFilter, query: string): LockedItem[] {
  const kind = KIND_FOR_FILTER[filter];
  const needle = query.trim().toLowerCase();

  return locks.filter((lock) => (!kind || lock.type === kind) && (!needle || lock.path.toLowerCase().includes(needle)));
}

/** The selection limited to paths still on screen, so hidden or unlocked rows never count. */
export function keepVisible(selected: ReadonlySet<string>, visible: LockedItem[]): Set<string> {
  return new Set(visible.filter((lock) => selected.has(lock.path)).map((lock) => lock.path));
}

/** The header checkbox: all, some (indeterminate) or none of the visible rows are selected. */
export function headerCheckState(selected: ReadonlySet<string>, visible: LockedItem[]): boolean | 'indeterminate' {
  const count = visible.filter((lock) => selected.has(lock.path)).length;

  if (count === 0) {
    return false;
  }

  return count === visible.length ? true : 'indeterminate';
}

/** A path as the person thinks of it: relative to the project folder. */
export function projectRelative(path: string, root: string): string {
  const prefix = root.endsWith('/') ? root : `${root}/`;

  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}
