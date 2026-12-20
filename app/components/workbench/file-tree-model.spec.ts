import { describe, expect, it } from 'vitest';
import {
  buildTreeRows,
  compareEntries,
  countLineChanges,
  isHiddenEntry,
  isWithin,
  keepExistingFolders,
  relativeToRoot,
  targetFolderFor,
  toggleInSet,
  visibleTreeRows,
  type TreeRow,
} from './file-tree-model';
import type { FileMap } from '~/lib/common/file-tree';
import type { FileHistory } from '~/types/actions';

const ROOT = '/home/project';
type Entry = FileMap[string];

const file: Entry = { type: 'file', content: '', isBinary: false };
const folder: Entry = { type: 'folder' };

/** A FileMap whose keys are written relative to ROOT ('' is ROOT itself). */
const inProject = (entries: Record<string, Entry>): FileMap =>
  Object.fromEntries(Object.entries(entries).map(([rel, entry]) => [rel ? `${ROOT}/${rel}` : ROOT, entry]));

const outline = (rows: TreeRow[]) =>
  rows.map((row) => `${'  '.repeat(row.depth)}${row.name}${row.kind === 'folder' ? '/' : ''}`);

describe('buildTreeRows', () => {
  it('orders folders before files, in natural name order, with each subtree under its folder', () => {
    const files = inProject({
      'zeta.ts': file,
      'src/file10.ts': file,
      'src/file2.ts': file,
      'src/lib/util.ts': file,
      'Alpha.md': file,
      assets: folder,
    });

    expect(outline(buildTreeRows(files, { rootFolder: ROOT, hideRoot: true }))).toEqual([
      'assets/',
      'src/',
      '  lib/',
      '    util.ts',
      '  file2.ts',
      '  file10.ts',
      'Alpha.md',
      'zeta.ts',
    ]);
  });

  it('shows the root folder as the top row unless hideRoot is set', () => {
    const files = inProject({ 'a.ts': file });

    expect(outline(buildTreeRows(files, { rootFolder: ROOT }))).toEqual(['project/', '  a.ts']);
    expect(outline(buildTreeRows(files, { rootFolder: ROOT, hideRoot: true }))).toEqual(['a.ts']);
  });

  it('labels the filesystem root "/" and nests everything under it', () => {
    const rows = buildTreeRows({ '/a/b.ts': file }, { rootFolder: '/' });

    expect(outline(rows)).toEqual(['//', '  a/', '    b.ts']);
    expect(rows.map((row) => row.fullPath)).toEqual(['/', '/a', '/a/b.ts']);
  });

  it('leaves out paths outside the root, including siblings that share its prefix', () => {
    const files: FileMap = {
      ...inProject({ 'in.ts': file }),
      [`${ROOT}2/out.ts`]: file,
      '/elsewhere/out.ts': file,
    };

    expect(outline(buildTreeRows(files, { rootFolder: ROOT, hideRoot: true }))).toEqual(['in.ts']);
  });

  it('ignores removed entries and the root entry itself', () => {
    const files = inProject({ '': folder, 'gone.ts': undefined, 'kept.ts': file });

    expect(outline(buildTreeRows(files, { rootFolder: ROOT, hideRoot: true }))).toEqual(['kept.ts']);
  });

  it('hides installed packages and build output by default, folder rows included', () => {
    const files = inProject({
      node_modules: folder,
      'node_modules/react/index.js': file,
      '.next/server.js': file,
      '.astro/types.d.ts': file,
      'notes.next.txt': file,
    });

    expect(outline(buildTreeRows(files, { rootFolder: ROOT, hideRoot: true }))).toEqual(['notes.next.txt']);
  });

  it('applies custom patterns: strings by exact name, regexes by full path, without leaving empty parents', () => {
    const files = inProject({
      'src/.DS_Store': file,
      'src/app.ts': file,
      'secret/key.pem': file,
    });

    const rows = buildTreeRows(files, { rootFolder: ROOT, hideRoot: true, hidden: ['.DS_Store', /\/secret\//] });

    expect(outline(rows)).toEqual(['src/', '  app.ts']);
  });

  it('keeps a path a file when a folder entry for it was seen first', () => {
    const files = inProject({ 'x/y.ts': file, x: folder });

    expect(buildTreeRows(files, { rootFolder: ROOT, hideRoot: true }).map((row) => row.kind)).toEqual([
      'folder',
      'file',
    ]);
  });
});

describe('visibleTreeRows', () => {
  const rows = buildTreeRows(
    {
      [`${ROOT}/a/b/c.ts`]: file,
      [`${ROOT}/a/d.ts`]: file,
      [`${ROOT}/e/f.ts`]: file,
      [`${ROOT}/g.ts`]: file,
    },
    { rootFolder: ROOT, hideRoot: true },
  );

  it('shows everything when nothing is collapsed', () => {
    expect(visibleTreeRows(rows, new Set())).toHaveLength(rows.length);
  });

  it('hides everything inside a collapsed folder but keeps the folder row and later siblings', () => {
    expect(outline(visibleTreeRows(rows, new Set([`${ROOT}/a`])))).toEqual(['a/', 'e/', '  f.ts', 'g.ts']);
  });

  it('hides only the nested part when an inner folder is collapsed', () => {
    expect(outline(visibleTreeRows(rows, new Set([`${ROOT}/a/b`])))).toEqual([
      'a/',
      '  b/',
      '  d.ts',
      'e/',
      '  f.ts',
      'g.ts',
    ]);
  });

  it('keeps an inner folder hidden while its parent is collapsed, whatever its own state', () => {
    const shown = visibleTreeRows(rows, new Set([`${ROOT}/a`, `${ROOT}/a/b`, `${ROOT}/e`]));

    expect(outline(shown)).toEqual(['a/', 'e/', 'g.ts']);
  });
});

describe('collapsed-set helpers', () => {
  const rows = buildTreeRows({ [`${ROOT}/a/x.ts`]: file }, { rootFolder: ROOT, hideRoot: true });

  it('drops folders that no longer exist and returns the same set when nothing changed', () => {
    const same = new Set([`${ROOT}/a`]);

    expect(keepExistingFolders(same, rows)).toBe(same);
    expect([...keepExistingFolders(new Set([`${ROOT}/a`, `${ROOT}/gone`]), rows)]).toEqual([`${ROOT}/a`]);
  });

  it('toggles membership without mutating the input', () => {
    const start = new Set(['a']);

    expect([...toggleInSet(start, 'a')]).toEqual([]);
    expect([...toggleInSet(start, 'b')]).toEqual(['a', 'b']);
    expect([...start]).toEqual(['a']);
  });
});

describe('path helpers', () => {
  it('isWithin respects segment boundaries', () => {
    expect(isWithin(ROOT, ROOT)).toBe(true);
    expect(isWithin(ROOT, `${ROOT}/a`)).toBe(true);
    expect(isWithin(ROOT, `${ROOT}x/a`)).toBe(false);
    expect(isWithin('/', '/anything')).toBe(true);
  });

  it('relativeToRoot strips the root folder', () => {
    expect(relativeToRoot(`${ROOT}/src/a.ts`, ROOT)).toBe('/src/a.ts');
    expect(relativeToRoot(`${ROOT}/src/a.ts`, `${ROOT}/`)).toBe('/src/a.ts');
    expect(relativeToRoot('/other/a.ts', ROOT)).toBe('/other/a.ts');
    expect(relativeToRoot('/a.ts')).toBe('/a.ts');
  });

  it('targetFolderFor uses the folder itself or a file’s parent', () => {
    expect(targetFolderFor({ kind: 'folder', fullPath: `${ROOT}/src` })).toBe(`${ROOT}/src`);
    expect(targetFolderFor({ kind: 'file', fullPath: `${ROOT}/src/a.ts` })).toBe(`${ROOT}/src`);
    expect(targetFolderFor({ kind: 'file', fullPath: '/a.ts' })).toBe('/');
  });

  it('isHiddenEntry tests folders with and without a trailing slash', () => {
    expect(isHiddenEntry(`${ROOT}/node_modules`, 'folder')).toBe(true);
    expect(isHiddenEntry(`${ROOT}/node_modules`, 'file')).toBe(false);
    expect(isHiddenEntry(`${ROOT}/a.ts`, 'file', ['a.ts'])).toBe(true);
    expect(isHiddenEntry(`${ROOT}/ba.ts`, 'file', ['a.ts'])).toBe(false);
  });

  it('isHiddenEntry is stable with global regexes', () => {
    const pattern = /secret/g;

    expect(isHiddenEntry('/secret', 'file', [pattern])).toBe(true);
    expect(isHiddenEntry('/secret', 'file', [pattern])).toBe(true);
  });

  it('compareEntries puts folders first then compares names naturally and case-insensitively', () => {
    expect(compareEntries({ kind: 'folder', name: 'z' }, { kind: 'file', name: 'a' })).toBeLessThan(0);
    expect(compareEntries({ kind: 'file', name: 'b2' }, { kind: 'file', name: 'B10' })).toBeLessThan(0);
  });
});

describe('countLineChanges', () => {
  const history = (originalContent: string, ...versions: string[]): FileHistory => ({
    originalContent,
    lastModified: 0,
    changes: [],
    versions: versions.map((content, timestamp) => ({ timestamp, content })),
  });

  it('is zero without history, without an original, or when content is unchanged', () => {
    expect(countLineChanges(undefined)).toEqual({ additions: 0, deletions: 0 });
    expect(countLineChanges(history('', 'new'))).toEqual({ additions: 0, deletions: 0 });
    expect(countLineChanges(history('a\r\nb', 'a\nb'))).toEqual({ additions: 0, deletions: 0 });
  });

  it('counts added and removed lines against the latest version', () => {
    const counts = countLineChanges(history('one\ntwo\nthree', 'ignored', 'one\nTWO\nthree\nfour'));

    expect(counts.additions).toBeGreaterThan(0);
    expect(counts.deletions).toBeGreaterThan(0);
  });

  it('reports only deletions when every version is gone', () => {
    const counts = countLineChanges(history('a\nb'));

    expect(counts.additions).toBe(0);
    expect(counts.deletions).toBeGreaterThan(0);
  });
});
