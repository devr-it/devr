import { describe, expect, it } from 'vitest';
import { collectLocks, headerCheckState, keepVisible, plural, projectRelative, visibleLocks } from './lock-list';

const files = {
  '/home/project/src/b.ts': { type: 'file', isLocked: true },
  '/home/project/src/a.ts': { type: 'file', isLocked: false },
  '/home/project/docs': { type: 'folder', isLocked: true },
  '/home/project/README.md': { type: 'file', isLocked: true },
  '/home/project/gone': undefined,
};

describe('lock list', () => {
  it('collects only locked files and folders, sorted by path', () => {
    expect(collectLocks(files)).toEqual([
      { path: '/home/project/docs', type: 'folder' },
      { path: '/home/project/README.md', type: 'file' },
      { path: '/home/project/src/b.ts', type: 'file' },
    ]);
  });

  it('filters by kind and by case-insensitive search text', () => {
    const locks = collectLocks(files);

    expect(visibleLocks(locks, 'folders', '').map((lock) => lock.path)).toEqual(['/home/project/docs']);
    expect(visibleLocks(locks, 'files', '').map((lock) => lock.path)).toHaveLength(2);
    expect(visibleLocks(locks, 'all', '  readme ').map((lock) => lock.path)).toEqual(['/home/project/README.md']);
    expect(visibleLocks(locks, 'folders', 'readme')).toEqual([]);
  });

  it('drops selected paths that are no longer visible', () => {
    const visible = visibleLocks(collectLocks(files), 'files', '');
    const kept = keepVisible(new Set(['/home/project/docs', '/home/project/src/b.ts']), visible);

    expect([...kept]).toEqual(['/home/project/src/b.ts']);
  });

  it('counts only visible rows for the header checkbox', () => {
    const visible = visibleLocks(collectLocks(files), 'all', '');

    expect(headerCheckState(new Set(), visible)).toBe(false);
    expect(headerCheckState(new Set(['/home/project/docs']), visible)).toBe('indeterminate');
    expect(headerCheckState(new Set(visible.map((lock) => lock.path)), visible)).toBe(true);

    // A selection that is all off screen does not check the header.
    expect(headerCheckState(new Set(['/elsewhere']), visible)).toBe(false);
    expect(headerCheckState(new Set(), [])).toBe(false);
  });

  it('shows paths relative to the project folder', () => {
    expect(projectRelative('/home/project/src/a.ts', '/home/project')).toBe('src/a.ts');
    expect(projectRelative('/home/project/src/a.ts', '/home/project/')).toBe('src/a.ts');
    expect(projectRelative('/home/projectx/a.ts', '/home/project')).toBe('/home/projectx/a.ts');
  });

  it('pluralises counts', () => {
    expect(plural(1, 'item')).toBe('1 item');
    expect(plural(0, 'item')).toBe('0 items');
  });
});
