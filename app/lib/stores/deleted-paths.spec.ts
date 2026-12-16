import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DELETED_PATHS_STORAGE_KEY, DeletedPaths } from './deleted-paths';

let saved: Map<string, string>;

beforeEach(() => {
  saved = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  });
});

afterEach(() => vi.unstubAllGlobals());

const file = { type: 'file' as const, content: '', isBinary: false };

it('survives a reload through storage', () => {
  new DeletedPaths().add('/p/a.ts', '/p/old');

  const reloaded = new DeletedPaths();

  expect(reloaded.has('/p/a.ts')).toBe(true);
  expect(reloaded.has('/p/old')).toBe(true);
  expect(JSON.parse(saved.get(DELETED_PATHS_STORAGE_KEY)!)).toEqual(['/p/a.ts', '/p/old']);
});

it('prunes deleted entries and the contents of deleted folders only', () => {
  const deleted = new DeletedPaths();
  deleted.add('/p/old');

  const result = deleted.prune({ '/p/old': { type: 'folder' }, '/p/old/x.ts': file, '/p/older.ts': file });

  expect(result?.removed.toSorted()).toEqual(['/p/old', '/p/old/x.ts']);
  expect(Object.keys(result!.files)).toEqual(['/p/older.ts']);
  expect(deleted.prune({ '/p/older.ts': file })).toBeUndefined();
});

it('forgets a path and the deleted folders around it once it exists again', () => {
  const deleted = new DeletedPaths();
  deleted.add('/p/old', '/p/old/inner', '/p/other.ts');

  deleted.restore('/p/old/inner/new.ts');

  expect(deleted.has('/p/old')).toBe(false);
  expect(deleted.has('/p/old/inner')).toBe(false);
  expect(deleted.has('/p/other.ts')).toBe(true);
  expect(new DeletedPaths().has('/p/old')).toBe(false);
});

it('ignores unreadable storage and reports it', () => {
  saved.set(DELETED_PATHS_STORAGE_KEY, '{not json');

  const onError = vi.fn();
  const deleted = new DeletedPaths(onError);

  expect(deleted.size).toBe(0);
  expect(onError).toHaveBeenCalledOnce();
});

it('clears everything', () => {
  const deleted = new DeletedPaths();
  deleted.add('/p/a.ts');
  deleted.clear();

  expect(new DeletedPaths().size).toBe(0);
});
