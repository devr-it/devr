import { vi, it, expect, describe, afterEach, beforeEach } from 'vitest';
import { type FileMap, FilesStore } from './workspace/files';
import type * as WC from '~/lib/devr-runtime/types';
import * as lockStore from '~/lib/persistence/file-locks';

/*
 * Scenario-style checks of FilesStore: each test walks through a short story
 * (edit, lock, delete, watch) against a recorded fake runtime.
 */

const BASE = '/home/project';
const p = (rel: string) => `${BASE}/${rel}`;
const txt = (content: string) => ({ type: 'file' as const, content, isBinary: false });

class Rig {
  readonly fsLog = {
    writeFile: vi.fn(async (_at: string, _data: unknown) => undefined),
    mkdir: vi.fn(async (_at: string, _opts?: unknown) => undefined),
    rm: vi.fn(async (_at: string, _opts?: unknown) => undefined),
    readdir: vi.fn(async (_at: string): Promise<string[]> => []),
  };

  #listener: (events: WC.PathWatcherEvent[]) => void = () => undefined;

  readonly runtime = {
    workdir: BASE,
    fs: this.fsLog,
    internal: {
      watchPaths: (_cfg: unknown, cb: (events: WC.PathWatcherEvent[]) => void) => {
        this.#listener = cb;
      },
    },
  } as unknown as WC.ProjectRuntime;

  push(...events: WC.PathWatcherEvent[]) {
    this.#listener(events);
  }

  async open(seed?: FileMap) {
    const tree = new FilesStore(Promise.resolve(this.runtime));

    if (seed) {
      tree.files.set(seed);
    }

    await Promise.resolve(seed);

    return tree;
  }
}

const neverBoots = () => new FilesStore(new Promise<WC.ProjectRuntime>(() => undefined));

function added(target: string, body?: string): WC.PathWatcherEvent {
  return body === undefined
    ? { type: 'add_dir', path: target, mtime: 2, ino: 2 }
    : { type: 'add_file', path: target, buffer: new TextEncoder().encode(body), mtime: 2, ino: 2 };
}

beforeEach(() => {
  const data: Record<string, string> = {};

  const fakeStorage = {
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => {
      data[k] = v;
    },
    removeItem: (k: string) => {
      delete data[k];
    },
  };

  Object.entries({ self: globalThis, localStorage: fakeStorage }).forEach(([name, value]) =>
    vi.stubGlobal(name, value),
  );
  lockStore.clearCache();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  lockStore.clearCache();
});

describe('edit history', () => {
  it('keeps the original baseline, ignores round trips, and clears on reset', async () => {
    const tree = await new Rig().open({ [p('main.py')]: txt('print(1)'), [p('util.py')]: txt('pass') });

    await tree.saveFile(p('main.py'), 'print(2)');
    await tree.saveFile(p('main.py'), 'print(3)');
    await tree.saveFile(p('util.py'), 'raise');
    await tree.saveFile(p('util.py'), 'pass');

    expect(Object.keys(tree.getModifiedFiles() ?? {})).toStrictEqual([p('main.py')]);
    expect(tree.getFileModifications()?.[p('main.py')]).toBeTruthy();

    tree.resetFileModifications();
    expect([tree.getModifiedFiles(), tree.getFileModifications()]).toStrictEqual([undefined, undefined]);
  });

  it('will not save unknown files or touch anything outside the project', async () => {
    const rig = new Rig();
    const tree = await rig.open();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await expect(tree.saveFile(p('unknown.py'), '#')).rejects.toThrow(/not in the project/);
    await expect(tree.createFile('/root/.bashrc', '#')).rejects.toThrow(/EINVAL/);
    await expect(tree.deleteFile(BASE)).rejects.toThrow(/EINVAL/);
    expect(rig.fsLog.writeFile).not.toHaveBeenCalled();
    expect(rig.fsLog.rm).not.toHaveBeenCalled();
  });

  it('saving a locked file keeps it locked', async () => {
    const tree = await new Rig().open({ [p('cfg.py')]: { ...txt('A'), isLocked: true, lockedByFolder: BASE } });

    await tree.saveFile(p('cfg.py'), 'B');

    expect(tree.getFile(p('cfg.py'))).toMatchObject({ isLocked: true, lockedByFolder: BASE, content: 'B' });
  });
});

describe('creating and removing', () => {
  it('creates text, binary and folder entries without counting them as edits', async () => {
    const rig = new Rig();
    const tree = await rig.open();

    await tree.createFile(p('pkg/mod.py'), 'x = 1');
    await tree.createFile(p('icon.ico'), new Uint8Array([255, 0, 7]));
    await tree.createFolder(p('assets'));

    expect(rig.fsLog.mkdir).toHaveBeenCalledWith('pkg', { recursive: true });
    expect(tree.getFile(p('pkg/mod.py'))).toMatchObject({ content: 'x = 1', isBinary: false });
    expect(tree.getFile(p('icon.ico'))).toMatchObject({ content: '/wAH', isBinary: true });
    expect(tree.getFileOrFolder(p('assets'))).toStrictEqual({ type: 'folder' });
    expect(tree.getModifiedFiles()).toBeUndefined();
  });

  it('deleting a folder drops its children and their edit baselines', async () => {
    const tree = await new Rig().open({
      [p('pkg')]: { type: 'folder' },
      [p('pkg/core.py')]: txt('c'),
      [p('pkg_extra.py')]: txt('e'),
    });
    await tree.saveFile(p('pkg/core.py'), 'c2');

    await tree.deleteFolder(p('pkg'));

    expect(Object.keys(tree.files.get())).toStrictEqual([p('pkg_extra.py')]);
    expect(tree.getModifiedFiles()).toBeUndefined();
  });

  it('a deleted path comes back after re-creation or a watcher report', async () => {
    vi.useFakeTimers();

    const rig = new Rig();
    const tree = await rig.open();
    tree.files.set({ [p('one.py')]: txt('1'), [p('two.py')]: txt('2') });

    await tree.deleteFile(p('one.py'));
    await tree.deleteFile(p('two.py'));
    await tree.createFile(p('one.py'), '1 again');
    rig.push(added(p('two.py'), '2 again'));
    await vi.advanceTimersByTimeAsync(150);

    const reopened = await rig.open({ [p('one.py')]: txt('1 again'), [p('two.py')]: txt('2 again') });

    expect(reopened.filesCount).toBe(2);
    expect(reopened.getFile(p('two.py'))?.content).toBe('2 again');
  });
});

describe('locks over a session', () => {
  it('locks a folder and a file, then releases them one way or another', () => {
    const tree = neverBoots();
    tree.files.set({ [p('pkg')]: { type: 'folder' }, [p('pkg/core.py')]: txt('c'), [p('top.py')]: txt('t') });

    expect(tree.lockFolder(p('pkg'), 'sess')).toBe(true);
    expect(tree.isFolderLocked(p('pkg'), 'sess')).toStrictEqual({ isLocked: true, lockedBy: p('pkg') });
    expect(tree.isFileLocked(p('pkg/core.py'), 'sess')).toStrictEqual({ locked: true, lockedBy: p('pkg') });
    expect(tree.isFileInLockedFolder(p('pkg/core.py'), 'sess')).toStrictEqual({ locked: true, lockedBy: p('pkg') });

    expect(tree.lockFile(p('top.py'), 'sess')).toBe(true);
    expect(tree.isFileLocked(p('top.py'), 'sess')).toStrictEqual({ locked: true, lockedBy: p('top.py') });

    tree.unlockFolder(p('pkg'), 'sess');
    expect(tree.isFileLocked(p('pkg/core.py'), 'sess')).toStrictEqual({ locked: false });

    tree.clearAllLocksForCurrentChat('sess');
    expect(tree.isFileLocked(p('top.py'), 'sess')).toStrictEqual({ locked: false });
  });

  it('cannot lock or unlock paths that do not exist', () => {
    const tree = neverBoots();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const results = [
      tree.lockFile(p('missing')),
      tree.lockFolder(p('missing')),
      tree.unlockFile(p('missing')),
      tree.unlockFolder(p('missing')),
    ];

    expect(results).toStrictEqual([false, false, false, false]);
    expect(tree.isFolderLocked(p('missing'))).toStrictEqual({ isLocked: false });
  });

  it('a folder lock saved earlier answers for its files and is copied onto them', () => {
    lockStore.addLockedFolder('default', p('pkg'));

    const tree = neverBoots();
    tree.files.set({ [p('pkg')]: { type: 'folder' }, [p('pkg/core.py')]: txt('c') });

    expect(tree.isFileLocked(p('pkg/core.py'))).toStrictEqual({ locked: true, lockedBy: p('pkg') });
    expect(tree.getFile(p('pkg/core.py'))).toMatchObject({ isLocked: true, lockedByFolder: p('pkg') });
  });

  it('a folder lock saved earlier answers for the folder itself', () => {
    lockStore.addLockedFolder('default', p('pkg'));

    const tree = neverBoots();
    tree.files.set({ [p('pkg')]: { type: 'folder' } });

    expect(tree.isFolderLocked(p('pkg'))).toStrictEqual({ isLocked: true, lockedBy: p('pkg') });
    expect(tree.getFileOrFolder(p('pkg'))).toMatchObject({ isLocked: true });
  });

  it('files the watcher reports inside a locked folder arrive locked', async () => {
    vi.useFakeTimers();
    lockStore.addLockedFolder('default', p('pkg'));

    const rig = new Rig();
    const tree = await rig.open();

    rig.push(added(p('pkg')), added(p('pkg/core.py'), 'c'));
    await vi.advanceTimersByTimeAsync(150);

    expect(tree.getFile(p('pkg/core.py'))).toMatchObject({ isLocked: true, lockedByFolder: p('pkg') });
  });
});
