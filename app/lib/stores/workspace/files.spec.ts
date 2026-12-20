import * as fc from 'fast-check';
import { vi, it, expect, describe, afterEach, beforeEach } from 'vitest';
import { DELETED_PATHS_STORAGE_KEY as TOMBSTONE_KEY } from './deleted-paths';
import { type FileMap, FilesStore } from './files';
import type * as WC from '~/lib/devr-runtime/types';
import * as locksDb from '~/lib/persistence/file-locks';
import * as usage from '~/lib/project-runtime/workspace-usage';

const HOME = '/home/project';
const inHome = (rel: string) => `${HOME}/${rel}`;

type WatchFn = (events: WC.PathWatcherEvent[]) => void;
type FsOverrides = Partial<{
  readdir: (p: string) => Promise<string[]>;
  rm: (p: string, o?: unknown) => Promise<void>;
  writeFile: (p: string, d: string | Uint8Array) => Promise<void>;
  mkdir: (p: string, o?: unknown) => Promise<void>;
}>;

/** Minimal runtime double: records fs traffic and hands out its watcher callback. */
function makeSandbox(over: FsOverrides = {}) {
  const fsCalls = {
    writeFile: vi.fn(over.writeFile ?? (async (_p: string, _d: string | Uint8Array) => undefined)),
    mkdir: vi.fn(over.mkdir ?? (async (_p: string, _o?: unknown) => undefined)),
    rm: vi.fn(over.rm ?? (async (_p: string, _o?: unknown) => undefined)),
    readdir: vi.fn(over.readdir ?? (async (_p: string): Promise<string[]> => [])),
  };

  const hook: { fire?: WatchFn } = {};

  const watchPaths = vi.fn((_cfg: unknown, cb: WatchFn) => {
    hook.fire = cb;
  });

  const container = { workdir: HOME, fs: fsCalls, internal: { watchPaths } } as unknown as WC.ProjectRuntime;

  return { container, fsCalls, watchPaths, fire: (events: WC.PathWatcherEvent[]) => hook.fire?.(events) };
}

async function settle() {
  for (let i = 0; i < 3; i++) {
    await Promise.resolve(i);
  }
}

async function openStore(container: WC.ProjectRuntime, seed?: FileMap) {
  const tree = new FilesStore(Promise.resolve(container));

  if (seed) {
    tree.files.set(seed);
  }

  await settle();

  return tree;
}

const countFiles = (t: FilesStore) => t.filesCount;
const doc = (content: string) => ({ type: 'file' as const, content, isBinary: false });
const dir = () => ({ type: 'folder' as const });
const bytesOf = (s: string) => new TextEncoder().encode(s);

function watchEvent(type: WC.PathWatcherEvent['type'], target: string, buffer?: Uint8Array): WC.PathWatcherEvent {
  return { type, path: target, buffer, mtime: 1, ino: 1 };
}

let kv: Map<string, string>;

const readJson = (key: string) => JSON.parse(kv.get(key) ?? '[]');
const quiet = () => vi.spyOn(console, 'log').mockImplementation(() => undefined);

beforeEach(() => {
  kv = new Map();

  const memory = {
    getItem: (k: string) => (kv.has(k) ? kv.get(k)! : null),
    setItem: (k: string, v: string) => {
      kv.set(k, v);
    },
    removeItem: (k: string) => {
      kv.delete(k);
    },
  };

  for (const [name, value] of Object.entries({ self: globalThis, localStorage: memory })) {
    vi.stubGlobal(name, value);
  }

  locksDb.clearCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  locksDb.clearCache();
});

describe('FilesStore lookups', () => {
  it('counts only file entries and getFile skips folders, holes and unknown paths', async () => {
    const { container } = makeSandbox();

    const tree = await openStore(container, {
      [inHome('pkg')]: dir(),
      [inHome('pkg/index.js')]: doc('one'),
      [inHome('readme.txt')]: doc('two'),
      [inHome('vanished.js')]: undefined,
    });

    expect(countFiles(tree)).toBe(2);
    expect(tree.getFile(inHome('pkg'))).toBeUndefined();
    expect(tree.getFileOrFolder(inHome('pkg'))).toEqual({ type: 'folder' });
    expect(tree.getFile(inHome('nope.js'))).toBeUndefined();
    expect(tree.getFile(inHome('readme.txt'))?.content).toBe('two');
  });
});

describe('FilesStore.saveFile', () => {
  it('writes every version through the relative path and mirrors it right away', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.string(), { minLength: 1, maxLength: 5 }), async (revisions) => {
        const { container, fsCalls } = makeSandbox();
        const target = inHome('journal.txt');
        const tree = await openStore(container, { [target]: doc('') });

        for (const rev of revisions) {
          await tree.saveFile(target, rev);
          expect(tree.getFile(target)).toMatchObject({ type: 'file', isBinary: false, content: rev });
        }

        expect(fsCalls.writeFile.mock.calls).toEqual(revisions.map((rev) => ['journal.txt', rev]));
        expect(fsCalls.mkdir).not.toHaveBeenCalled();
        expect(usage.hasUsedWorkspace(container)).toBe(true);
      }),
      { numRuns: 25 },
    );
  });

  it('makes the parent directory of a nested path first', async () => {
    const { container, fsCalls } = makeSandbox();
    const target = inHome('web/components/Card.tsx');
    const tree = await openStore(container, { [target]: doc('before') });

    await tree.saveFile(target, 'after');

    expect(fsCalls.mkdir.mock.calls).toEqual([['web/components', { recursive: true }]]);
    expect(fsCalls.writeFile.mock.calls).toEqual([['web/components/Card.tsx', 'after']]);
  });

  it('carries over the lock flags already on the entry', async () => {
    const { container } = makeSandbox();
    const target = inHome('vault/key.txt');

    const tree = await openStore(container, {
      [target]: { ...doc('k1'), isLocked: true, lockedByFolder: inHome('vault') },
    });

    await tree.saveFile(target, 'k2');

    expect(tree.getFile(target)).toStrictEqual({
      type: 'file',
      isBinary: false,
      content: 'k2',
      isLocked: true,
      lockedByFolder: inHome('vault'),
    });
  });

  it('throws for a path the map does not know and writes nothing', async () => {
    const { container, fsCalls } = makeSandbox();
    const tree = await openStore(container);
    quiet();

    await expect(tree.saveFile(inHome('ghost.js'), 'boo')).rejects.toThrow(/not in the project/);
    expect(fsCalls.writeFile).not.toHaveBeenCalled();
  });

  it.each([
    ['the workdir itself', HOME],
    ['a system path', '/var/log/syslog'],
    ['a dot-dot escape', `${HOME}/../sibling/x.txt`],
    ['a lookalike prefix', '/home/projectile/y.txt'],
  ])('rejects %s as outside the workdir', async (_label, target) => {
    const { container, fsCalls } = makeSandbox();
    const tree = await openStore(container, { [target]: doc('seed') });
    quiet();

    await expect(tree.saveFile(target, 'nope')).rejects.toThrow(/EINVAL/);
    expect(fsCalls.writeFile).not.toHaveBeenCalled();
  });

  it('rethrows a failing write and leaves map and baselines untouched', async () => {
    const { container } = makeSandbox({
      writeFile: async () => {
        throw new Error('ENOSPC: quota');
      },
    });

    const target = inHome('data.csv');
    const tree = await openStore(container, { [target]: doc('1,2') });
    quiet();

    await expect(tree.saveFile(target, '3,4')).rejects.toThrow('ENOSPC: quota');
    expect(tree.getFile(target)?.content).toBe('1,2');
    expect(tree.getModifiedFiles()).toBeUndefined();
  });
});

describe('FilesStore change tracking', () => {
  it('compares against the first baseline and forgets everything on reset', async () => {
    const { container } = makeSandbox();
    const changed = inHome('changed.js');
    const restored = inHome('restored.js');
    const tree = await openStore(container, { [changed]: doc('alpha'), [restored]: doc('orig') });

    expect(tree.getModifiedFiles()).toBeUndefined();
    expect(tree.getFileModifications()).toBeUndefined();

    await tree.saveFile(changed, 'beta');
    await tree.saveFile(changed, 'gamma');
    await tree.saveFile(restored, 'tmp');
    await tree.saveFile(restored, 'orig');

    const modified = tree.getModifiedFiles() ?? {};
    expect(Object.keys(modified)).toEqual([changed]);
    expect(modified[changed]?.content).toBe('gamma');
    expect(tree.getFileModifications()?.[changed]).toBeDefined();

    tree.resetFileModifications();
    expect(tree.getModifiedFiles()).toBeUndefined();
    expect(tree.getFileModifications()).toBeUndefined();
  });

  it('drops the baseline of a deleted file', async () => {
    const { container } = makeSandbox();
    const target = inHome('scratch.js');
    const tree = await openStore(container, { [target]: doc('x') });

    await tree.saveFile(target, 'y');
    await tree.deleteFile(target);
    tree.files.setKey(target, doc('z'));

    expect(tree.getModifiedFiles()).toBeUndefined();
  });

  it('a newly created file is its own baseline, so it is not reported as modified', async () => {
    const { container } = makeSandbox();
    const tree = await openStore(container);

    await tree.createFile(inHome('fresh.js'), 'content');

    expect(tree.getModifiedFiles()).toBeUndefined();
  });
});

describe('FilesStore.createFile / createFolder', () => {
  it('creates a text file plus its folders and stores it unlocked', async () => {
    const { container, fsCalls } = makeSandbox();
    const tree = await openStore(container);

    expect(await tree.createFile(inHome('routes/about.tsx'), 'export default 1')).toBe(true);

    expect(fsCalls.mkdir).toHaveBeenCalledWith('routes', { recursive: true });
    expect(fsCalls.writeFile).toHaveBeenCalledWith('routes/about.tsx', 'export default 1');
    expect(tree.getFile(inHome('routes/about.tsx'))).toStrictEqual({
      type: 'file',
      content: 'export default 1',
      isBinary: false,
      isLocked: false,
    });
  });

  it('writes an empty string when no content is passed', async () => {
    const { container, fsCalls } = makeSandbox();
    const tree = await openStore(container);

    await tree.createFile(inHome('.gitkeep'));

    expect(fsCalls.writeFile.mock.calls[0]).toEqual(['.gitkeep', '']);
    expect(tree.getFile(inHome('.gitkeep'))?.content).toBe('');
  });

  it('passes raw bytes to the runtime and mirrors them as base64', async () => {
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ maxLength: 48 }), async (raw) => {
        const { container, fsCalls } = makeSandbox();
        const tree = await openStore(container);

        await tree.createFile(inHome('blob.dat'), raw);

        expect(Array.from(fsCalls.writeFile.mock.calls[0][1] as Uint8Array)).toEqual(Array.from(raw));
        expect(tree.getFile(inHome('blob.dat'))).toMatchObject({
          content: Buffer.from(raw).toString('base64'),
          isBinary: true,
        });
      }),
      { numRuns: 20 },
    );
  });

  it('makes folders recursively and records them as folders', async () => {
    const { container, fsCalls } = makeSandbox();
    const tree = await openStore(container);

    expect(await tree.createFolder(inHome('x/y/z'))).toBe(true);

    expect(fsCalls.mkdir).toHaveBeenCalledWith('x/y/z', { recursive: true });
    expect(tree.getFileOrFolder(inHome('x/y/z'))).toStrictEqual({ type: 'folder' });
    expect(usage.hasUsedWorkspace(container)).toBe(true);
  });

  it('refuses to create outside the workdir', async () => {
    const { container, fsCalls } = makeSandbox();
    const tree = await openStore(container);
    quiet();

    await expect(tree.createFile('/usr/bin/sneaky', 'rm')).rejects.toThrow(/EINVAL/);
    await expect(tree.createFolder(`${HOME}/../escape`)).rejects.toThrow(/EINVAL/);
    expect(fsCalls.writeFile).not.toHaveBeenCalled();
    expect(fsCalls.mkdir).not.toHaveBeenCalled();
  });
});

describe('FilesStore deletion', () => {
  it('removes one file from runtime and map', async () => {
    const { container, fsCalls } = makeSandbox();
    const tree = await openStore(container, { [inHome('one.js')]: doc('1'), [inHome('two.js')]: doc('2') });

    expect(await tree.deleteFile(inHome('one.js'))).toBe(true);

    expect(fsCalls.rm.mock.calls).toEqual([['one.js']]);
    expect(tree.getFile(inHome('one.js'))).toBeUndefined();
    expect(countFiles(tree)).toBe(1);
  });

  it('removes a folder subtree but spares a sibling with the same prefix', async () => {
    const { container, fsCalls } = makeSandbox();

    const tree = await openStore(container, {
      [inHome('docs')]: dir(),
      [inHome('docs/intro.md')]: doc('i'),
      [inHome('docs/api')]: dir(),
      [inHome('docs/api/ref.md')]: doc('r'),
      [inHome('docs-site.config.js')]: doc('keep me'),
    });

    expect(await tree.deleteFolder(inHome('docs'))).toBe(true);

    expect(fsCalls.rm.mock.calls).toEqual([['docs', { recursive: true }]]);
    expect(Object.keys(tree.files.get())).toEqual([inHome('docs-site.config.js')]);
  });

  it('refuses to delete the workdir itself', async () => {
    const { container, fsCalls } = makeSandbox();
    const tree = await openStore(container);
    quiet();

    await expect(tree.deleteFile(HOME)).rejects.toThrow(/EINVAL/);
    await expect(tree.deleteFolder('/opt')).rejects.toThrow(/EINVAL/);
    expect(fsCalls.rm).not.toHaveBeenCalled();
  });

  it('remembers deleted folders so a tree rebuilt from stale data omits them', async () => {
    const segment = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/);

    await fc.assert(
      fc.asyncProperty(segment, fc.uniqueArray(segment, { minLength: 1, maxLength: 4 }), async (top, leaves) => {
        kv.clear();

        const { container } = makeSandbox();
        const gone = inHome(top);
        const survivor = inHome(`${top}.survivor.txt`);

        const stale: FileMap = {
          [gone]: dir(),
          ...Object.fromEntries(leaves.map((leaf) => [`${gone}/nested/${leaf}.txt`, doc(leaf)])),
          [survivor]: doc('ok'),
        };

        const before = await openStore(container, stale);
        await before.deleteFolder(gone);

        expect(readJson(TOMBSTONE_KEY)).toContain(gone);

        const after = await openStore(container, stale);
        expect(Object.keys(after.files.get())).toEqual([survivor]);
        expect(after.filesCount).toBe(1);
      }),
      { numRuns: 15 },
    );
  });

  it('un-remembers a deletion when the same path is created again', async () => {
    const { container } = makeSandbox();
    const target = inHome('phoenix.js');
    const tree = await openStore(container, { [target]: doc('first') });

    await tree.deleteFile(target);
    await tree.createFile(target, 'second');

    const later = await openStore(container, { [target]: doc('second') });
    expect(later.getFile(target)?.content).toBe('second');
  });
});

describe('FilesStore.reset', () => {
  it('clears the map without waiting on a runtime that never arrives', async () => {
    const tree = new FilesStore(new Promise<WC.ProjectRuntime>(() => undefined));
    tree.files.set({ [inHome('a.js')]: doc('a') });

    await tree.reset({ clearContainer: false });

    expect(tree.files.get()).toStrictEqual({});
    expect(countFiles(tree)).toBe(0);
  });

  it('by default removes every top-level entry in the workdir', async () => {
    const { container, fsCalls } = makeSandbox({ readdir: async () => ['public', 'tsconfig.json'] });
    const tree = await openStore(container, { [inHome('tsconfig.json')]: doc('{}') });

    await tree.reset();

    expect(fsCalls.readdir.mock.calls).toEqual([['.']]);
    expect(fsCalls.rm.mock.calls).toEqual([
      ['public', { recursive: true }],
      ['tsconfig.json', { recursive: true }],
    ]);
    expect(tree.files.get()).toStrictEqual({});
  });

  it('with skipUnusedWorkspace, spares a runtime nobody wrote to', async () => {
    const { container, fsCalls } = makeSandbox({ readdir: async () => ['stale.log'] });
    const tree = await openStore(container);

    await tree.reset({ skipUnusedWorkspace: true });
    expect(fsCalls.readdir).not.toHaveBeenCalled();

    usage.markWorkspaceUsed(container);
    await tree.reset({ skipUnusedWorkspace: true });
    expect(fsCalls.rm.mock.calls).toEqual([['stale.log', { recursive: true }]]);
  });

  it('swallows and logs a failure to empty the workdir', async () => {
    const { container } = makeSandbox({
      readdir: async () => {
        throw new Error('EIO: device');
      },
    });

    const tree = await openStore(container);
    const logged = quiet();

    await expect(tree.reset()).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalled();
  });

  it('forgets baselines and tombstones', async () => {
    const { container } = makeSandbox();
    const tree = await openStore(container, { [inHome('p.js')]: doc('p'), [inHome('q.js')]: doc('q') });

    await tree.saveFile(inHome('p.js'), 'p2');
    await tree.deleteFile(inHome('q.js'));
    await tree.reset({ clearContainer: false });

    tree.files.set({ [inHome('p.js')]: doc('unrelated') });
    expect(tree.getModifiedFiles()).toBeUndefined();
    expect(readJson(TOMBSTONE_KEY)).toEqual([]);
  });
});

describe('FilesStore watcher', () => {
  it('subscribes to the workdir with contents and skips node_modules', async () => {
    const { container, watchPaths } = makeSandbox();
    await openStore(container);

    expect(watchPaths).toHaveBeenCalledTimes(1);

    const cfg = watchPaths.mock.calls[0][0] as { include: string[]; exclude: string[]; includeContent: boolean };
    expect(cfg.include).toEqual([`${HOME}/**`]);
    expect(cfg.includeContent).toBe(true);
    expect(cfg.exclude).toContain('**/node_modules');
  });

  it('discards buffered events from the previous project while keeping new events', async () => {
    vi.useFakeTimers();

    const { container, fire } = makeSandbox();
    const tree = await openStore(container);
    fire([watchEvent('add_file', inHome('old.js'), bytesOf('old'))]);
    await tree.reset({ clearContainer: false });
    fire([watchEvent('add_file', inHome('new.js'), bytesOf('new'))]);
    await vi.advanceTimersByTimeAsync(120);
    expect(tree.getFile(inHome('old.js'))).toBeUndefined();
    expect(tree.getFile(inHome('new.js'))?.content).toBe('new');
  });

  it('batches a burst into one update and stays quiet for no-op events', async () => {
    vi.useFakeTimers();

    const { container, fire } = makeSandbox();
    const tree = await openStore(container);
    const seen = vi.fn();
    const unlisten = tree.files.listen(seen);
    const body = bytesOf('let n = 42;');

    fire([watchEvent('add_dir', inHome('srv/')), watchEvent('add_file', inHome('srv/main.js'), body)]);
    fire([watchEvent('add_file', inHome('srv-env.js'), body)]);
    await vi.advanceTimersByTimeAsync(120);

    expect(seen).toHaveBeenCalledTimes(1);
    expect(tree.getFileOrFolder(inHome('srv'))).toMatchObject({ type: 'folder' });
    expect(tree.getFile(inHome('srv/main.js'))?.content).toBe('let n = 42;');
    expect(countFiles(tree)).toBe(2);

    const untouched = tree.getFile(inHome('srv-env.js'));

    fire([watchEvent('change', inHome('srv/main.js'), body), watchEvent('add_dir', inHome('srv'))]);
    await vi.advanceTimersByTimeAsync(120);
    expect(seen).toHaveBeenCalledTimes(1);

    fire([watchEvent('remove_dir', inHome('srv')), watchEvent('remove_file', inHome('srv/main.js'))]);
    await vi.advanceTimersByTimeAsync(120);

    expect(seen).toHaveBeenCalledTimes(2);
    expect(tree.getFileOrFolder(inHome('srv'))).toBeUndefined();
    expect(tree.getFile(inHome('srv-env.js'))).toBe(untouched);
    expect(countFiles(tree)).toBe(1);

    unlisten();
  });

  it('flags reported files that have a saved lock', async () => {
    vi.useFakeTimers();
    kv.set(
      locksDb.LOCKS_STORAGE_KEY,
      JSON.stringify([{ chatId: 'default', path: inHome('guarded.js'), isFolder: false }]),
    );

    const { container, fire } = makeSandbox();
    const tree = await openStore(container);

    fire([watchEvent('add_file', inHome('guarded.js'), bytesOf('g'))]);
    await vi.advanceTimersByTimeAsync(120);

    expect(tree.getFile(inHome('guarded.js'))?.isLocked).toBe(true);
  });

  it('a path the watcher reports again is no longer treated as deleted', async () => {
    vi.useFakeTimers();

    const { container, fire } = makeSandbox();
    const tree = await openStore(container, { [inHome('back.js')]: doc('b') });

    await tree.deleteFile(inHome('back.js'));
    expect(readJson(TOMBSTONE_KEY)).toContain(inHome('back.js'));

    fire([watchEvent('add_file', inHome('back.js'), bytesOf('b2'))]);
    await vi.advanceTimersByTimeAsync(120);

    expect(tree.getFile(inHome('back.js'))?.content).toBe('b2');
    expect(readJson(TOMBSTONE_KEY)).not.toContain(inHome('back.js'));
  });
});

describe('FilesStore locking', () => {
  const stored = () => readJson(locksDb.LOCKS_STORAGE_KEY);

  it('locks then unlocks a file for an explicit project', async () => {
    const { container } = makeSandbox();
    const target = inHome('creds.env');
    const tree = await openStore(container, { [target]: doc('s') });

    expect(tree.lockFile(target, 'proj-a')).toBe(true);
    expect(tree.getFile(target)?.isLocked).toBe(true);
    expect(tree.isFileLocked(target, 'proj-a')).toStrictEqual({ locked: true, lockedBy: target });
    expect(stored()).toEqual([{ chatId: 'proj-a', path: target, isFolder: false }]);

    expect(tree.unlockFile(target, 'proj-a')).toBe(true);
    expect(tree.getFile(target)).toMatchObject({ isLocked: false, lockedByFolder: undefined });
    expect(tree.isFileLocked(target, 'proj-a')).toStrictEqual({ locked: false });
    expect(stored()).toEqual([]);
  });

  it('returns false when the entry is missing or of the other kind', async () => {
    const { container } = makeSandbox();
    const tree = await openStore(container, { [inHome('box')]: dir(), [inHome('item.js')]: doc('i') });
    quiet();

    expect(tree.lockFile(inHome('box'))).toBe(false);
    expect(tree.unlockFile(inHome('absent.js'))).toBe(false);
    expect(tree.lockFolder(inHome('item.js'))).toBe(false);
    expect(tree.unlockFolder(inHome('absent'))).toBe(false);
    expect(stored()).toEqual([]);
  });

  it('a folder lock covers its contents only, and lifting it frees them', async () => {
    const { container } = makeSandbox();
    const folder = inHome('kernel');

    const tree = await openStore(container, {
      [folder]: dir(),
      [`${folder}/boot.js`]: doc('b'),
      [inHome('kernel-tools.js')]: doc('t'),
    });

    expect(tree.lockFolder(folder, 'pp')).toBe(true);
    expect(tree.isFolderLocked(folder, 'pp')).toStrictEqual({ isLocked: true, lockedBy: folder });
    expect(tree.isFileLocked(`${folder}/boot.js`, 'pp')).toStrictEqual({ locked: true, lockedBy: folder });
    expect(tree.isFileLocked(inHome('kernel-tools.js'), 'pp')).toStrictEqual({ locked: false });
    expect(tree.isFileInLockedFolder(`${folder}/later.js`, 'pp')).toStrictEqual({ locked: true, lockedBy: folder });

    expect(tree.unlockFolder(folder, 'pp')).toBe(true);
    expect(tree.isFolderLocked(folder, 'pp')).toStrictEqual({ isLocked: false });
    expect(tree.isFileLocked(`${folder}/boot.js`, 'pp')).toStrictEqual({ locked: false });
  });

  it('reads a lock from storage for the right project and copies it onto the entry', async () => {
    const { container } = makeSandbox();
    const target = inHome('shared.js');
    const tree = await openStore(container, { [target]: doc('x') });

    kv.set(locksDb.LOCKS_STORAGE_KEY, JSON.stringify([{ chatId: 'elsewhere', path: target, isFolder: false }]));
    locksDb.clearCache();

    expect(tree.isFileLocked(target)).toStrictEqual({ locked: false });
    expect(tree.isFileLocked(target, 'elsewhere')).toStrictEqual({ locked: true, lockedBy: target });
    expect(tree.getFile(target)?.isLocked).toBe(true);
  });

  it('treats unknown files and folders as unlocked', async () => {
    const { container } = makeSandbox();
    const tree = await openStore(container);

    expect(tree.isFileLocked(inHome('void.js'))).toStrictEqual({ locked: false });
    expect(tree.isFolderLocked(inHome('void'))).toStrictEqual({ isLocked: false });
  });

  it('clears one project’s locks everywhere and leaves other projects alone', async () => {
    const { container } = makeSandbox();

    const tree = await openStore(container, {
      [inHome('lib')]: dir(),
      [inHome('lib/x.js')]: doc('x'),
      [inHome('y.js')]: doc('y'),
    });

    tree.lockFolder(inHome('lib'), 'ours');
    tree.lockFile(inHome('y.js'), 'ours');
    tree.lockFile(inHome('y.js'), 'others');

    tree.clearAllLocksForCurrentChat('ours');

    expect(Object.values(tree.files.get()).filter((entry) => entry?.isLocked)).toHaveLength(0);
    expect(stored()).toEqual([{ chatId: 'others', path: inHome('y.js'), isFolder: false }]);
  });

  it('applies saved locks of the open project as soon as the runtime is up', async () => {
    kv.set(locksDb.LOCKS_STORAGE_KEY, JSON.stringify([{ chatId: 'default', path: inHome('pin.js'), isFolder: false }]));

    const { container } = makeSandbox();
    const tree = await openStore(container, { [inHome('pin.js')]: doc('p') });

    expect(tree.getFile(inHome('pin.js'))?.isLocked).toBe(true);
  });
});
