/*
 * The project's file tree as Devr sees it.
 *
 * `files` mirrors the runtime's working directory, keyed by absolute path. The
 * runtime is either the in-browser one or a Devr Sandbox; both offer the same fs
 * and watcher API, so nothing here cares which. Writes hit the runtime first and
 * are mirrored straight away rather than waiting for the watcher's echo.
 *
 * Three kinds of bookkeeping ride along:
 *   baselines  each edited file's content from before the first edit since the
 *              last chat message, so that message can describe what changed;
 *   tombstones paths deleted here, so a late or stale source cannot revive them;
 *   locks      flags copied from the open project's saved locks.
 */

import * as nano from 'nanostores';
import { DeletedPaths as Tombstones } from './deleted-paths';
import { applySavedLocks, folderLockPatch, folderUnlockPatch, isBelow, withoutLockFlags } from './file-map-locks';
import { applyFileWatchEvents as foldWatchEvents } from './file-watch-events';
import { toBase64 } from '~/lib/devr-runtime/runtime';
import type * as Runtime from '~/lib/devr-runtime/types';
import * as savedLocks from '~/lib/persistence/file-locks';
import * as workspace from '~/lib/project-runtime/workspace-usage';
import { bufferWatchEvents as batchedBy } from '~/utils/buffer';
import { WORK_DIR as PROJECT_ROOT } from '~/utils/constants';
import { computeFileModifications as describeChanges } from '~/utils/diff';
import { createScopedLogger } from '~/utils/logger';
import { path as posix } from '~/utils/path';

const log = createScopedLogger('files');

/** Watcher events are gathered this long and then applied as one update. */
const WATCH_WINDOW_MS = 100;

const WATCHED = {
  include: [`${PROJECT_ROOT}/**`],
  exclude: ['**/node_modules', '.git', '**/package-lock.json'],
  includeContent: true,
};

/** `lockedByFolder` is set when the lock is inherited: the locked folder it comes from. */
type LockInfo = Partial<{ isLocked: boolean; lockedByFolder: string }>;

export interface File extends LockInfo {
  type: 'file';
  content: string;

  /** Binary files keep `content` empty (or base64, when Devr wrote them). */
  isBinary: boolean;
}

export interface Folder extends LockInfo {
  type: 'folder';
}

export type FileMap = Record<string, File | Folder | undefined>;

type LockAnswer = { locked: boolean; lockedBy?: string };
type FolderLockAnswer = { isLocked: boolean; lockedBy?: string };

const FILE_UNLOCKED: Readonly<LockAnswer> = Object.freeze({ locked: false });
const FOLDER_UNLOCKED: Readonly<FolderLockAnswer> = Object.freeze({ isLocked: false });

type WatchBatch = Array<[events: Runtime.PathWatcherEvent[]]>;

/** Survives dev hot reloads: the first module instance creates it, later ones reuse it. */
function hotStable<T>(slot: string, build: () => T): T {
  const stash = import.meta.hot?.data;

  if (!stash) {
    return build();
  }

  stash[slot] ??= build();

  return stash[slot] as T;
}

/**
 * Turns an absolute path into the workdir-relative one the runtime fs expects.
 * The workdir itself, and anything outside it, is refused.
 */
function workdirRelative(workdir: string, target: string, verb: string): string {
  const relative = posix.relative(workdir, target);
  const escapes = relative === '..' || relative.startsWith('../') || posix.isAbsolute(relative);

  if (relative === '' || escapes) {
    throw new Error(`EINVAL: invalid path, ${verb} '${target}'`);
  }

  return relative;
}

/** Calls back whenever the tab moves to another project, client-side navigation included. */
function onProjectSwitch(callback: (chatId: string) => void) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  let last = savedLocks.getCurrentChatId();

  const compare = () => {
    const now = savedLocks.getCurrentChatId();

    if (now === last) {
      return;
    }

    last = now;
    callback(now);
  };

  // pushState has no event; a router navigation does re-render the page, though
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(compare).observe(document, { childList: true, subtree: true });
  }

  window.addEventListener('popstate', compare);
}

/** The project a lock call is about: the one given, else the one open in this tab. */
const projectOf = (chatId?: string) => chatId || savedLocks.getCurrentChatId();

export class FilesStore {
  #runtime: Promise<Runtime.ProjectRuntime>;

  /** path -> content before the first edit since the last chat message. */
  #baselines = hotStable('modifiedFiles', () => new Map<string, string>());

  #tombstones = new Tombstones((message, error) => log.error(message, error));

  /** Every entry of the runtime's working directory, by absolute path. */
  files: nano.MapStore<FileMap> = hotStable('files', () => nano.map<FileMap>({}));

  constructor(runtime: Promise<Runtime.ProjectRuntime>) {
    this.#runtime = runtime;
    this.#applySavedLocks();

    onProjectSwitch((chatId) => {
      log.info(`Now on project ${chatId}; applying its locks`);
      this.#applySavedLocks(chatId);
    });

    // another tab changed the locks
    globalThis.window?.addEventListener('storage', ({ key }) => {
      if (key === savedLocks.LOCKS_STORAGE_KEY) {
        savedLocks.clearCache();
        this.#applySavedLocks();
      }
    });

    void this.#watchRuntime();
  }

  /** Number of files (folders not counted). */
  get filesCount() {
    let count = 0;

    for (const entry of Object.values(this.files.get())) {
      count += entry?.type === 'file' ? 1 : 0;
    }

    return count;
  }

  /* ------------------------------------------------------------------ reading */

  /** A file entry; undefined for folders and unknown paths. */
  getFile(target: string): File | undefined {
    const entry = this.files.get()[target];
    return entry?.type === 'file' ? entry : undefined;
  }

  getFileOrFolder(target: string) {
    return this.files.get()[target];
  }

  /** For each changed file, a diff or its whole body, whichever is shorter. */
  getFileModifications() {
    return describeChanges(this.files.get(), this.#baselines);
  }

  /** Files whose content no longer equals their baseline; undefined when there are none. */
  getModifiedFiles(): Record<string, File> | undefined {
    const current = this.files.get();

    const changed = [...this.#baselines].flatMap(([target, before]) => {
      const entry = current[target];
      return entry?.type === 'file' && entry.content !== before ? [[target, entry] as const] : [];
    });

    return changed.length > 0 ? Object.fromEntries(changed) : undefined;
  }

  /** The changes went out with a chat message: start counting afresh. */
  resetFileModifications() {
    this.#baselines.clear();
  }

  /* -------------------------------------------------------------------- locks */

  lockFile(target: string, chatId?: string) {
    const entry = this.getFile(target);

    if (entry === undefined) {
      log.error(`Cannot lock ${target}: no such file`);
      return false;
    }

    this.files.setKey(target, { ...entry, isLocked: true });
    savedLocks.addLockedFile(projectOf(chatId), target);

    return true;
  }

  unlockFile(target: string, chatId?: string) {
    const entry = this.getFile(target);

    if (entry === undefined) {
      log.error(`Cannot unlock ${target}: no such file`);
      return false;
    }

    this.files.setKey(target, { ...entry, isLocked: false, lockedByFolder: undefined });
    savedLocks.removeLockedFile(projectOf(chatId), target);

    return true;
  }

  lockFolder(folder: string, chatId?: string) {
    if (!this.#isFolder(folder)) {
      log.error(`Cannot lock ${folder}: no such folder`);
      return false;
    }

    this.#merge(folderLockPatch(this.files.get(), folder));
    savedLocks.addLockedFolder(projectOf(chatId), folder);

    return true;
  }

  unlockFolder(folder: string, chatId?: string) {
    if (!this.#isFolder(folder)) {
      log.error(`Cannot unlock ${folder}: no such folder`);
      return false;
    }

    this.#merge(folderUnlockPatch(this.files.get(), folder));
    savedLocks.removeLockedFolder(projectOf(chatId), folder);

    return true;
  }

  /**
   * Whether a file is write-protected, and by which path (itself or a folder
   * above it). A lock known only to storage is copied onto the entry, so the
   * next check is answered from memory.
   */
  isFileLocked(target: string, chatId?: string): LockAnswer {
    const entry = this.getFile(target);

    if (entry === undefined) {
      return { ...FILE_UNLOCKED };
    }

    if (entry.isLocked === true) {
      return { locked: true, lockedBy: entry.lockedByFolder ?? target };
    }

    const stored = savedLocks.isFileLocked(target, projectOf(chatId));

    if (stored.locked) {
      this.files.setKey(target, { ...entry, isLocked: true, lockedByFolder: inheritedFrom(stored.lockedBy, target) });
    }

    return stored.locked ? stored : { ...FILE_UNLOCKED };
  }

  isFileInLockedFolder(target: string, chatId?: string): LockAnswer {
    return savedLocks.isPathInLockedFolder(projectOf(chatId), target);
  }

  isFolderLocked(folder: string, chatId?: string): FolderLockAnswer {
    const entry = this.getFileOrFolder(folder);

    if (entry?.type !== 'folder') {
      return { ...FOLDER_UNLOCKED };
    }

    if (entry.isLocked) {
      return { isLocked: true, lockedBy: entry.lockedByFolder ?? folder };
    }

    const stored = savedLocks.isFolderLocked(folder, projectOf(chatId));

    if (!stored.locked) {
      return { ...FOLDER_UNLOCKED };
    }

    const source = inheritedFrom(stored.lockedBy, folder);
    this.files.setKey(
      folder,
      source ? { ...entry, isLocked: true, lockedByFolder: source } : { type: 'folder', isLocked: true },
    );

    return { isLocked: true, lockedBy: stored.lockedBy };
  }

  clearAllLocksForCurrentChat(chatId?: string): void {
    const unflagged = withoutLockFlags(this.files.get());

    if (unflagged) {
      this.files.set(unflagged);
    }

    savedLocks.clearAllLocksForChat(projectOf(chatId));
  }

  /* ------------------------------------------------------------------ writing */

  /**
   * Forgets every entry and, by default, empties the runtime's working directory
   * too: the map is only a mirror, and clearing one side alone would leak the old
   * project's files into the preview or into the next project's snapshot.
   * `skipUnusedWorkspace` leaves a runtime alone that nothing has written to.
   */
  async reset(options: { clearContainer?: boolean; skipUnusedWorkspace?: boolean } = {}) {
    const { clearContainer: wipeRuntime = true, skipUnusedWorkspace: spareUntouched = false } = options;

    this.files.set({});
    this.#baselines.clear();
    this.#tombstones.clear();

    if (!wipeRuntime) {
      return;
    }

    const runtime = await this.#runtime;

    if (spareUntouched && !workspace.hasUsedWorkspace(runtime)) {
      return;
    }

    try {
      for (const name of await runtime.fs.readdir('.')) {
        await runtime.fs.rm(name, { recursive: true });
      }
    } catch (error) {
      log.error('Could not empty the working directory', error);
    }
  }

  /** Replaces the text of a file that already exists; throws for unknown paths. */
  async saveFile(target: string, content: string) {
    await this.#attempt(`save ${target}`, async (runtime) => {
      const relative = workdirRelative(runtime.workdir, target, 'write');
      const previous = this.getFile(target);

      if (!previous) {
        throw new Error(`Cannot save ${target}: it is not in the project`);
      }

      await writeThrough(runtime, relative, content);

      if (!this.#baselines.has(target)) {
        this.#baselines.set(target, previous.content);
      }

      // look again: a lock may have landed, or the entry been replaced, during the write
      const { isLocked = false, lockedByFolder } = this.getFile(target) ?? previous;

      this.files.setKey(target, { type: 'file', content, isBinary: false, isLocked, lockedByFolder });
      this.#tombstones.restore(target);
    });
  }

  /** Creates or overwrites a file. Byte content is mirrored as base64. */
  async createFile(target: string, content: string | Uint8Array = '') {
    return this.#attempt(`create ${target}`, async (runtime) => {
      const relative = workdirRelative(runtime.workdir, target, 'create');
      const binary = typeof content !== 'string';
      const mirrored = binary ? toBase64(content) : content;

      await writeThrough(runtime, relative, content);

      this.files.setKey(target, { type: 'file', content: mirrored, isBinary: binary, isLocked: false });

      if (!this.#baselines.has(target)) {
        this.#baselines.set(target, mirrored);
      }

      this.#tombstones.restore(target);

      return true;
    });
  }

  async createFolder(folder: string) {
    return this.#attempt(`create ${folder}`, async (runtime) => {
      const relative = workdirRelative(runtime.workdir, folder, 'create');

      workspace.markWorkspaceUsed(runtime);
      await runtime.fs.mkdir(relative, { recursive: true });

      this.files.setKey(folder, { type: 'folder' });
      this.#tombstones.restore(folder);

      return true;
    });
  }

  async deleteFile(target: string) {
    return this.#attempt(`delete ${target}`, async (runtime) => {
      const relative = workdirRelative(runtime.workdir, target, 'delete');

      workspace.markWorkspaceUsed(runtime);
      await runtime.fs.rm(relative);
      this.#drop([target]);

      return true;
    });
  }

  async deleteFolder(folder: string) {
    return this.#attempt(`delete ${folder}`, async (runtime) => {
      const relative = workdirRelative(runtime.workdir, folder, 'delete');

      workspace.markWorkspaceUsed(runtime);
      await runtime.fs.rm(relative, { recursive: true });

      const descendants = Object.keys(this.files.get()).filter((candidate) => isBelow(candidate, folder));
      this.#drop([folder, ...descendants]);

      return true;
    });
  }

  /* ---------------------------------------------------------------- internals */

  /** Awaits the runtime, runs `work`, and logs (then rethrows) a failure. */
  async #attempt<T>(what: string, work: (runtime: Runtime.ProjectRuntime) => Promise<T>): Promise<T> {
    const runtime = await this.#runtime;

    try {
      return await work(runtime);
    } catch (error) {
      log.error(`Could not ${what}`, error);
      throw error;
    }
  }

  #isFolder(target: string) {
    return this.getFileOrFolder(target)?.type === 'folder';
  }

  /** Takes entries out of the map and the baselines, and tombstones them. */
  #drop(targets: string[]) {
    const remaining = { ...this.files.get() };

    targets.forEach((target) => {
      delete remaining[target];
      this.#baselines.delete(target);
    });

    this.files.set(remaining);
    this.#tombstones.add(...targets);
  }

  #merge(patch: FileMap) {
    if (Object.keys(patch).length === 0) {
      return;
    }

    this.files.set({ ...this.files.get(), ...patch });
  }

  /** Copies the saved locks of a project (the open one by default) onto the map. */
  #applySavedLocks(chatId = savedLocks.getCurrentChatId()) {
    try {
      savedLocks.migrateLegacyLocks(chatId);

      const flagged = applySavedLocks(this.files.get(), savedLocks.getLockedItemsForChat(chatId));

      if (flagged) {
        this.files.set(flagged);
      }
    } catch (error) {
      log.error('Could not apply the saved locks', error);
    }
  }

  /** One store update per watcher batch, with the saved locks re-applied. */
  #onWatchBatch(batch: WatchBatch) {
    const events = batch.flat(2);

    // whatever the runtime reports as present is alive again, whatever was deleted here
    for (const { type, path: reported } of events) {
      if (type === 'add_file' || type === 'add_dir' || type === 'change') {
        this.#tombstones.restore(reported.replace(/\/+$/, ''));
      }
    }

    const folded = foldWatchEvents(this.files.get(), events);

    if (folded) {
      const locked = applySavedLocks(folded, savedLocks.getLockedItemsForChat(savedLocks.getCurrentChatId()));
      this.files.set(locked ?? folded);
    }
  }

  async #watchRuntime() {
    const runtime = await this.#runtime;

    // entries restored before the runtime came up may include deleted ones
    const pruned = this.#tombstones.prune(this.files.get());

    if (pruned) {
      pruned.removed.forEach((target) => this.#baselines.delete(target));
      this.files.set(pruned.files);
    }

    runtime.internal.watchPaths(
      WATCHED,
      batchedBy(WATCH_WINDOW_MS, (batch: WatchBatch) => this.#onWatchBatch(batch)),
    );

    this.#applySavedLocks();
  }
}

/** The folder a stored lock comes from, when it is not the entry's own lock. */
function inheritedFrom(lockedBy: string | undefined, self: string): string | undefined {
  return lockedBy && lockedBy !== self ? lockedBy : undefined;
}

/** Writes through the runtime fs, creating parent folders as needed. */
async function writeThrough(runtime: Runtime.ProjectRuntime, relative: string, data: string | Uint8Array) {
  const parent = posix.dirname(relative);

  workspace.markWorkspaceUsed(runtime);

  if (parent !== '.') {
    await runtime.fs.mkdir(parent, { recursive: true });
  }

  await runtime.fs.writeFile(relative, data);
}
