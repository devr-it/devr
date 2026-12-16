import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFolderContents, writeFilesInto } from '../src/main/folderAccess';
import { LIMITS, isInside, looksLikeText, normalizeRelativePath, resolveInside, validateWriteBatch } from '../src/main/pathSafety';

describe('normalizeRelativePath', () => {
  it('accepts plain relative paths and normalizes separators', () => {
    expect(normalizeRelativePath('src/app.tsx')).toBe('src/app.tsx');
    expect(normalizeRelativePath('./src//lib\\util.ts')).toBe('src/lib/util.ts');
    expect(normalizeRelativePath('.env.example')).toBe('.env.example');
  });

  it.each([
    '../secret',
    'src/../../etc/passwd',
    '/etc/passwd',
    '\\\\server\\share\\x',
    'C:\\Windows\\system32',
    'c:/x',
    '~/.ssh/id_rsa',
    'a\0b',
    '',
    '.',
    './',
    'node_modules/x/index.js',
    'src/.git/config',
    'file.txt:stream',
    'trailing.',
    'trailing ',
  ])('rejects %j', (p) => {
    expect(() => normalizeRelativePath(p)).toThrow();
  });

  it('rejects non-strings and very long paths', () => {
    expect(() => normalizeRelativePath(42)).toThrow();
    expect(() => normalizeRelativePath('a/'.repeat(LIMITS.maxPathLength))).toThrow();
  });
});

describe('resolveInside / isInside', () => {
  const root = path.resolve('/tmp/project');

  it('keeps paths inside the root', () => {
    expect(resolveInside(root, 'a/b.txt')).toBe(path.join(root, 'a', 'b.txt'));
    expect(isInside(root, path.join(root, 'a'))).toBe(true);
    expect(isInside(root, root)).toBe(true);
  });

  it('does not confuse sibling folders with the same prefix', () => {
    expect(isInside(root, path.resolve('/tmp/project-evil/x'))).toBe(false);
    expect(isInside(root, path.resolve('/tmp'))).toBe(false);
  });
});

describe('validateWriteBatch', () => {
  it('rejects bad shapes, duplicates and oversize batches', () => {
    expect(() => validateWriteBatch('nope')).toThrow();
    expect(() => validateWriteBatch([{ path: 'a.txt' }])).toThrow();
    expect(() => validateWriteBatch([{ path: 'a.txt', content: 'x' }, { path: 'A.txt', content: 'y' }])).toThrow();
    expect(() => validateWriteBatch(Array.from({ length: LIMITS.maxWriteFiles + 1 }, (_, i) => ({ path: `f${i}`, content: '' })))).toThrow();
    expect(validateWriteBatch([{ path: './a.txt', content: 'x' }])).toEqual([{ path: 'a.txt', content: 'x' }]);
  });
});

describe('looksLikeText', () => {
  it('detects binary by NUL bytes', () => {
    expect(looksLikeText(Buffer.from('hello'))).toBe(true);
    expect(looksLikeText(Buffer.from([0x89, 0x50, 0x00, 0x47]))).toBe(false);
  });
});

describe('folder access on disk', () => {
  let dir: string;
  let outside: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'devr-folder-'));
    outside = await mkdtemp(path.join(os.tmpdir(), 'devr-outside-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it('reads text files, skipping node_modules, .git, binaries, large files and links', async () => {
    await mkdir(path.join(dir, 'src'));
    await mkdir(path.join(dir, 'node_modules', 'x'), { recursive: true });
    await mkdir(path.join(dir, '.git'));
    await writeFile(path.join(dir, 'src', 'a.ts'), 'export const a = 1;');
    await writeFile(path.join(dir, 'README.md'), '# hi');
    await writeFile(path.join(dir, 'node_modules', 'x', 'i.js'), 'x');
    await writeFile(path.join(dir, '.git', 'HEAD'), 'ref');
    await writeFile(path.join(dir, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    await writeFile(path.join(dir, 'big.txt'), 'a'.repeat(LIMITS.maxFileBytes + 1));
    await writeFile(path.join(outside, 'secret.txt'), 'secret');
    await symlink(path.join(outside, 'secret.txt'), path.join(dir, 'link.txt'));

    const snap = await readFolderContents(dir);

    expect(snap.files.map((f) => f.path).sort()).toEqual(['README.md', 'src/a.ts']);
    expect(snap.files.find((f) => f.path === 'src/a.ts')?.content).toBe('export const a = 1;');
    expect(snap.skipped).toEqual(
      expect.arrayContaining([
        { path: 'logo.png', reason: 'binary' },
        { path: 'big.txt', reason: 'too-large' },
        { path: 'link.txt', reason: 'symlink' },
      ]),
    );
    expect(JSON.stringify(snap)).not.toContain('secret');
    expect(snap.truncated).toBe(false);
  });

  it('writes files inside the folder, creating subfolders', async () => {
    const result = await writeFilesInto(dir, [
      { path: 'src/new/file.ts', content: 'ok' },
      { path: 'README.md', content: '# new' },
    ]);

    expect(result.written).toEqual(['src/new/file.ts', 'README.md']);
    expect(await readFile(path.join(dir, 'src', 'new', 'file.ts'), 'utf8')).toBe('ok');
  });

  it('refuses traversal before writing anything', async () => {
    await expect(
      writeFilesInto(dir, [
        { path: 'ok.txt', content: 'fine' },
        { path: '../escape.txt', content: 'bad' },
      ]),
    ).rejects.toThrow();
    await expect(readFile(path.join(dir, 'ok.txt'), 'utf8')).rejects.toThrow();
  });

  it('refuses to write through a symlinked folder or replace a symlinked file', async () => {
    await symlink(outside, path.join(dir, 'linked'));
    await expect(writeFilesInto(dir, [{ path: 'linked/pwned.txt', content: 'x' }])).rejects.toThrow();
    await expect(readFile(path.join(outside, 'pwned.txt'), 'utf8')).rejects.toThrow();

    await writeFile(path.join(outside, 'target.txt'), 'original');
    await symlink(path.join(outside, 'target.txt'), path.join(dir, 'file-link.txt'));
    await expect(writeFilesInto(dir, [{ path: 'file-link.txt', content: 'x' }])).rejects.toThrow();
    expect(await readFile(path.join(outside, 'target.txt'), 'utf8')).toBe('original');
  });
});
