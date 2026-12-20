import { describe, expect, it, vi } from 'vitest';
import { createRuntimeFs, relativePath, type ClonedFile, type RuntimeFs } from './git-fs';

describe('relativePath', () => {
  it.each([
    ['/home/project', '/home/project/src/a.ts', 'src/a.ts'],
    ['/home/project/', '/home/project', '.'],
    ['/home/project', '/home/other/x', '../other/x'],
    ['/home/project', '/home/project/.git//index', '.git/index'],
  ])('relativePath(%s, %s) = %s', (from, to, expected) => {
    expect(relativePath(from, to)).toBe(expected);
  });
});

function fakeRuntime(tree: Record<string, 'file' | 'dir'> = {}) {
  const fs = {
    readFile: vi.fn(async (_path: string, encoding?: string) => (encoding ? 'text' : new Uint8Array([1]))),
    writeFile: vi.fn(async () => undefined),
    mkdir: vi.fn(async () => undefined),
    rm: vi.fn(async () => undefined),
    readdir: vi.fn(async (dir: string, options?: { withFileTypes?: boolean }) => {
      const prefix = dir === '.' ? '' : `${dir}/`;

      const children = Object.entries(tree).filter(
        ([path]) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'),
      );

      if (!Object.keys(tree).some((path) => path.startsWith(prefix)) && dir !== '.') {
        throw new Error('missing directory');
      }

      return options?.withFileTypes
        ? children.map(([path, kind]) => ({
            name: path.slice(prefix.length),
            isFile: () => kind === 'file',
            isDirectory: () => kind === 'dir',
          }))
        : children.map(([path]) => path.slice(prefix.length));
    }),
  };

  return fs;
}

const setup = (tree?: Record<string, 'file' | 'dir'>) => {
  const fs = fakeRuntime(tree);
  const written: Record<string, ClonedFile> = {};
  const onChange = vi.fn();

  const client = createRuntimeFs({
    fs: fs as unknown as RuntimeFs,
    workdir: '/home/project',
    onWrite: (path, file) => {
      written[path] = file;
    },
    onChange,
  });

  return {
    fs,
    written,
    onChange,
    promises: client.promises as unknown as Record<string, (...args: any[]) => Promise<any>>,
  };
};

describe('createRuntimeFs', () => {
  it('writes inside the workdir, records each file and reports the change', async () => {
    const { fs, written, onChange, promises } = setup();
    const bytes = new Uint8Array([1, 2]);

    await promises.writeFile('/home/project/src/a.bin', bytes);
    await promises.writeFile('/home/project/.git/HEAD', 'ref: x', { encoding: 'utf8' });
    await promises.writeFile('/home/project/README.md', 'hi');

    expect(fs.writeFile).toHaveBeenNthCalledWith(1, 'src/a.bin', bytes);
    expect(fs.writeFile).toHaveBeenNthCalledWith(2, '.git/HEAD', 'ref: x', 'utf8');
    expect(fs.writeFile).toHaveBeenNthCalledWith(3, 'README.md', 'hi', 'utf8');
    expect(written).toEqual({
      'src/a.bin': { data: bytes, encoding: undefined },
      '.git/HEAD': { data: 'ref: x', encoding: 'utf8' },
      'README.md': { data: 'hi', encoding: undefined },
    });
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('reads as text only when an encoding is asked for', async () => {
    const { fs, promises } = setup();

    await expect(promises.readFile('/home/project/a', { encoding: 'utf8' })).resolves.toBe('text');
    await expect(promises.readFile('/home/project/a')).resolves.toEqual(new Uint8Array([1]));
    expect(fs.readFile).toHaveBeenNthCalledWith(1, 'a', 'utf8');
    expect(fs.readFile).toHaveBeenNthCalledWith(2, 'a');
  });

  it('creates directories recursively and removes with the right recursion', async () => {
    const { fs, onChange, promises } = setup();

    await promises.mkdir('/home/project/.git/objects');
    await promises.rmdir('/home/project/old');
    await promises.unlink('/home/project/file');

    expect(fs.mkdir).toHaveBeenCalledWith('.git/objects', { recursive: true });
    expect(fs.rm).toHaveBeenNthCalledWith(1, 'old', { recursive: true });
    expect(fs.rm).toHaveBeenNthCalledWith(2, 'file', { recursive: false });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('answers stat from the parent directory listing', async () => {
    const { promises } = setup({ src: 'dir', 'src/a.ts': 'file' });

    expect((await promises.stat('/home/project/src')).isDirectory()).toBe(true);
    expect((await promises.lstat('/home/project/src/a.ts')).isFile()).toBe(true);
    expect((await promises.stat('/home/project')).isDirectory()).toBe(true);
  });

  it('reports a missing path as ENOENT, also when its parent is missing', async () => {
    const { promises } = setup({ src: 'dir' });

    await expect(promises.stat('/home/project/src/nope')).rejects.toMatchObject({ code: 'ENOENT', syscall: 'stat' });
    await expect(promises.stat('/home/project/.git/index')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses symlinks, has no links to read and accepts chmod', async () => {
    const { promises } = setup();

    await expect(promises.symlink('a', '/home/project/b')).rejects.toMatchObject({ code: 'EPERM' });
    await expect(promises.readlink('/home/project/b')).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(promises.chmod('/home/project/b', 0o755)).resolves.toBeUndefined();
  });
});
