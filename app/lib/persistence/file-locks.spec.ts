import { beforeEach, describe, expect, it } from 'vitest';
import {
  LOCKS_STORAGE_KEY,
  addLockedFile,
  addLockedFolder,
  clearAllLocksForChat,
  clearCache,
  getLockedItemsForChat,
  isFileLocked,
  isFolderLocked,
  migrateLegacyLocks,
  removeLockedFile,
} from './file-locks';

beforeEach(() => {
  localStorage.clear();
  clearCache();
});

describe('file locks', () => {
  it('locks a file in one project only', () => {
    addLockedFile('a', 'src/app.ts');

    expect(isFileLocked('src/app.ts', 'a')).toEqual({ locked: true, lockedBy: 'src/app.ts' });
    expect(isFileLocked('src/app.ts', 'b')).toEqual({ locked: false });
    expect(isFileLocked('src/app.tsx', 'a')).toEqual({ locked: false });

    removeLockedFile('a', 'src/app.ts');
    expect(isFileLocked('src/app.ts', 'a')).toEqual({ locked: false });
  });

  it('locks everything inside a locked folder, and nothing beside it', () => {
    addLockedFolder('a', 'src/db');

    expect(isFileLocked('src/db/schema.ts', 'a')).toEqual({ locked: true, lockedBy: 'src/db' });
    expect(isFolderLocked('src/db/migrations', 'a')).toEqual({ locked: true, lockedBy: 'src/db' });
    expect(isFolderLocked('src/db', 'a')).toEqual({ locked: true, lockedBy: 'src/db' });
    expect(isFileLocked('src/dbx/file.ts', 'a')).toEqual({ locked: false });
  });

  it('saves locks in this browser, once per path', () => {
    addLockedFile('a', 'x.ts');
    addLockedFile('a', 'x.ts');
    addLockedFolder('a', 'lib');

    expect(JSON.parse(localStorage.getItem(LOCKS_STORAGE_KEY)!)).toEqual([
      { chatId: 'a', path: 'x.ts', isFolder: false },
      { chatId: 'a', path: 'lib', isFolder: true },
    ]);

    clearCache();
    expect(getLockedItemsForChat('a')).toHaveLength(2);

    clearAllLocksForChat('a');
    expect(getLockedItemsForChat('a')).toEqual([]);
  });

  it('gives older saved locks to the open project and ignores broken entries', () => {
    localStorage.setItem(LOCKS_STORAGE_KEY, JSON.stringify([{ path: 'old.ts' }, { nope: true }, null]));

    migrateLegacyLocks('current');

    expect(getLockedItemsForChat('current')).toEqual([{ chatId: 'current', path: 'old.ts', isFolder: false }]);
  });

  it('treats unreadable storage as no locks', () => {
    localStorage.setItem(LOCKS_STORAGE_KEY, '{not json');
    expect(isFileLocked('a.ts', 'a')).toEqual({ locked: false });
  });
});
