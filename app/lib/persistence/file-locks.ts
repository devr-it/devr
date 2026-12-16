/*
 * Locked files and folders: paths the AI must not change, chosen per project.
 * Saved in this browser as a list of { chatId, path, isFolder }; a locked
 * folder locks everything inside it.
 */

export const LOCKS_STORAGE_KEY = 'devr.lockedFiles';

export interface FileLock {
  chatId: string;
  path: string;
  isFolder: boolean;
}

export interface LockState {
  locked: boolean;
  lockedBy?: string;
}

let cached: FileLock[] | null = null;

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function isLock(value: unknown): value is FileLock {
  const lock = value as FileLock;
  return Boolean(lock) && typeof lock.chatId === 'string' && typeof lock.path === 'string' && lock.path.length > 0;
}

function read(): FileLock[] {
  if (cached) {
    return cached;
  }

  let parsed: unknown = [];

  try {
    parsed = JSON.parse(storage()?.getItem(LOCKS_STORAGE_KEY) ?? '[]');
  } catch {
    parsed = [];
  }

  cached = (Array.isArray(parsed) ? parsed : [])
    .filter(isLock)
    .map(({ chatId, path, isFolder }) => ({ chatId, path, isFolder: Boolean(isFolder) }));

  return cached;
}

function write(locks: FileLock[]) {
  cached = locks;

  try {
    storage()?.setItem(LOCKS_STORAGE_KEY, JSON.stringify(locks));
  } catch {
    // Storage full or blocked: the locks still hold for this session.
  }
}

if (typeof window !== 'undefined') {
  // Another tab changed the locks.
  window.addEventListener('storage', (event) => {
    if (event.key === LOCKS_STORAGE_KEY) {
      cached = null;
    }
  });
}

/** The project open in this tab: the id in /chat/<id>, else "default". */
export function getCurrentChatId(): string {
  if (typeof window === 'undefined') {
    return 'default';
  }

  return window.location.pathname.match(/\/chat\/([^/]+)/)?.[1] ?? 'default';
}

/** Forget what was read, so the next check reads storage again. */
export function clearCache() {
  cached = null;
}

/** Older saved locks had no project or kind: they belong to the project open now and are files. */
export function migrateLegacyLocks(chatId: string) {
  let parsed: unknown;

  try {
    parsed = JSON.parse(storage()?.getItem(LOCKS_STORAGE_KEY) ?? '[]');
  } catch {
    return;
  }

  if (!Array.isArray(parsed) || parsed.every((item) => item?.chatId && typeof item.isFolder === 'boolean')) {
    return;
  }

  write(
    parsed
      .filter((item) => item && typeof item.path === 'string' && item.path)
      .map((item) => ({ chatId: item.chatId || chatId, path: item.path, isFolder: Boolean(item.isFolder) })),
  );
}

export function getLockedItemsForChat(chatId: string): FileLock[] {
  return read().filter((lock) => lock.chatId === chatId);
}

export function getLockedFilesForChat(chatId: string): FileLock[] {
  return getLockedItemsForChat(chatId).filter((lock) => !lock.isFolder);
}

export function getLockedFoldersForChat(chatId: string): FileLock[] {
  return getLockedItemsForChat(chatId).filter((lock) => lock.isFolder);
}

function lock(chatId: string, path: string, isFolder: boolean) {
  write([...read().filter((item) => !(item.chatId === chatId && item.path === path)), { chatId, path, isFolder }]);
}

function unlock(chatId: string, path: string) {
  write(read().filter((item) => !(item.chatId === chatId && item.path === path)));
}

export const addLockedFile = (chatId: string, path: string) => lock(chatId, path, false);
export const addLockedFolder = (chatId: string, path: string) => lock(chatId, path, true);
export const removeLockedFile = unlock;
export const removeLockedFolder = unlock;

export function clearAllLocksForChat(chatId: string) {
  write(read().filter((item) => item.chatId !== chatId));
}

/** Locked because a folder that contains the path is locked. */
export function isPathInLockedFolder(chatId: string, path: string): LockState {
  const folder = getLockedFoldersForChat(chatId).find((item) => path.startsWith(`${item.path.replace(/\/+$/, '')}/`));
  return folder ? { locked: true, lockedBy: folder.path } : { locked: false };
}

/** A file is locked by its own lock or by a folder around it. */
export function isFileLocked(path: string, chatId = getCurrentChatId()): LockState {
  if (getLockedFilesForChat(chatId).some((item) => item.path === path)) {
    return { locked: true, lockedBy: path };
  }

  return isPathInLockedFolder(chatId, path);
}

/** A folder is locked by its own lock or by a folder around it. */
export function isFolderLocked(path: string, chatId = getCurrentChatId()): LockState {
  if (getLockedFoldersForChat(chatId).some((item) => item.path === path)) {
    return { locked: true, lockedBy: path };
  }

  return isPathInLockedFolder(chatId, path);
}
