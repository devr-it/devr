/*
 * Paths the person deleted from the project.
 *
 * The runtime's watcher and a restored snapshot can both describe files that
 * were removed a moment ago. Remembering the deletions (in this browser) keeps
 * those entries from coming back into the file tree.
 */
import { isAtOrBelow } from './file-map-locks';
import type { FileMap } from '~/lib/common/file-tree';

export const DELETED_PATHS_STORAGE_KEY = 'devr-deleted-paths';

function browserStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export interface PruneResult {
  files: FileMap;
  removed: string[];
}

export class DeletedPaths {
  #paths = new Set<string>();
  #onError: (message: string, error: unknown) => void;

  constructor(onError: (message: string, error: unknown) => void = () => undefined) {
    this.#onError = onError;
    this.#load();
  }

  get size() {
    return this.#paths.size;
  }

  has(entryPath: string) {
    return this.#paths.has(entryPath);
  }

  /** Remembers `entryPaths` as deleted and saves the list. */
  add(...entryPaths: string[]) {
    for (const entryPath of entryPaths) {
      this.#paths.add(entryPath);
    }

    this.#save();
  }

  /**
   * The path exists again (it was written or created). Forget it, and any
   * deleted folder that contains it, so it is not hidden on the next load.
   */
  restore(entryPath: string) {
    let changed = false;

    for (const deleted of this.#paths) {
      if (deleted === entryPath || entryPath.startsWith(`${deleted.replace(/\/+$/, '')}/`)) {
        this.#paths.delete(deleted);
        changed = true;
      }
    }

    if (changed) {
      this.#save();
    }
  }

  clear() {
    this.#paths.clear();
    this.#save();
  }

  /** Drops every entry that was deleted, or that sits inside a deleted folder. */
  prune(files: FileMap): PruneResult | undefined {
    if (this.#paths.size === 0) {
      return undefined;
    }

    const deleted = [...this.#paths];
    const removed = Object.keys(files).filter((entryPath) => deleted.some((gone) => isAtOrBelow(entryPath, gone)));

    if (removed.length === 0) {
      return undefined;
    }

    const next = { ...files };

    for (const entryPath of removed) {
      delete next[entryPath];
    }

    return { files: next, removed };
  }

  #load() {
    try {
      const saved = browserStorage()?.getItem(DELETED_PATHS_STORAGE_KEY);
      const parsed: unknown = saved ? JSON.parse(saved) : [];

      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          if (typeof entry === 'string' && entry) {
            this.#paths.add(entry);
          }
        }
      }
    } catch (error) {
      this.#onError('Could not read the deleted paths', error);
    }
  }

  #save() {
    try {
      browserStorage()?.setItem(DELETED_PATHS_STORAGE_KEY, JSON.stringify([...this.#paths]));
    } catch (error) {
      this.#onError('Could not save the deleted paths', error);
    }
  }
}
