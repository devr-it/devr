import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applySavedLocks,
  folderLockPatch,
  folderUnlockPatch,
  isAtOrBelow,
  isBelow,
  withoutLockFlags,
} from './file-map-locks';
import type { FileMap } from '~/lib/common/file-tree';

const text = (content = 'x') => ({ type: 'file' as const, content, isBinary: false });

const project: FileMap = {
  '/p/src': { type: 'folder' },
  '/p/src/a.ts': text(),
  '/p/src/lib': { type: 'folder' },
  '/p/src/lib/b.ts': text(),
  '/p/src-other.ts': text(),
  '/p/README.md': text(),
};

describe('path containment', () => {
  it('treats only real descendants as below a folder', () => {
    expect(isBelow('/p/src/a.ts', '/p/src')).toBe(true);
    expect(isBelow('/p/src/a.ts', '/p/src/')).toBe(true);
    expect(isBelow('/p/src', '/p/src')).toBe(false);
    expect(isBelow('/p/src-other.ts', '/p/src')).toBe(false);
    expect(isAtOrBelow('/p/src', '/p/src/')).toBe(true);
  });

  it('never treats a sibling sharing a name prefix as contained', () => {
    const segment = fc.stringMatching(/^[a-z]{1,8}$/);

    fc.assert(
      fc.property(segment, segment, (folder, suffix) => {
        expect(isAtOrBelow(`/p/${folder}${suffix}`, `/p/${folder}`)).toBe(suffix === '');
      }),
    );
  });
});

describe('folder locks', () => {
  it('locks the folder and everything inside it, and nothing beside it', () => {
    const patch = folderLockPatch(project, '/p/src');

    expect(Object.keys(patch).toSorted()).toEqual(['/p/src', '/p/src/a.ts', '/p/src/lib', '/p/src/lib/b.ts']);
    expect(patch['/p/src']).toEqual({ type: 'folder', isLocked: true });
    expect(patch['/p/src/lib/b.ts']).toMatchObject({ isLocked: true, lockedByFolder: '/p/src', content: 'x' });
  });

  it('unlocks only what the folder itself locked', () => {
    const locked = { ...project, ...folderLockPatch(project, '/p/src') };
    locked['/p/src/a.ts'] = { ...text(), isLocked: true };

    const patch = folderUnlockPatch(locked, '/p/src');
    const after = { ...locked, ...patch };

    expect(after['/p/src']?.isLocked).toBe(false);
    expect(after['/p/src/lib/b.ts']).toMatchObject({ isLocked: false, lockedByFolder: undefined });
    expect(after['/p/src/a.ts']?.isLocked).toBe(true);
  });

  it('round-trips: locking then unlocking a folder leaves every entry unlocked', () => {
    const locked = { ...project, ...folderLockPatch(project, '/p/src') };
    const unlocked = { ...locked, ...folderUnlockPatch(locked, '/p/src') };

    expect(Object.values(unlocked).every((entry) => !entry?.isLocked)).toBe(true);
  });
});

describe('saved locks', () => {
  it('applies file and folder locks, the folder winning inside it', () => {
    const next = applySavedLocks(project, [
      { chatId: 'c', path: '/p/README.md', isFolder: false },
      { chatId: 'c', path: '/p/src/a.ts', isFolder: false },
      { chatId: 'c', path: '/p/src', isFolder: true },
    ]);

    expect(next?.['/p/README.md']).toMatchObject({ isLocked: true, lockedByFolder: undefined });
    expect(next?.['/p/src/a.ts']).toMatchObject({ isLocked: true, lockedByFolder: '/p/src' });
    expect(next?.['/p/src-other.ts']?.isLocked).toBeUndefined();
  });

  it('returns undefined when there is nothing new to apply', () => {
    const locks = [{ chatId: 'c', path: '/p/src', isFolder: true }];
    const once = applySavedLocks(project, locks)!;

    expect(applySavedLocks(once, locks)).toBeUndefined();
    expect(applySavedLocks(project, [])).toBeUndefined();
    expect(applySavedLocks(project, [{ chatId: 'c', path: '/p/missing', isFolder: false }])).toBeUndefined();
  });

  it('clears every flag', () => {
    const locked = applySavedLocks(project, [{ chatId: 'c', path: '/p/src', isFolder: true }])!;
    const cleared = withoutLockFlags(locked)!;

    expect(Object.values(cleared).some((entry) => entry?.isLocked)).toBe(false);
    expect(withoutLockFlags(cleared)).toBeUndefined();
  });
});
