import { describe, expect, it } from 'vitest';
import { editorLine, groupHits, previewHit, toHits } from './search-results';

describe('search results', () => {
  it('turns raw matches into absolute, 1-based hits with safe defaults', () => {
    expect(toHits([{ path: 'src/a.ts' }], '/home/project')).toEqual([
      { path: '/home/project/src/a.ts', line: 1, text: '', start: 0, end: 0 },
    ]);
  });

  it('groups hits by file in first-seen order', () => {
    const hits = toHits(
      [
        { path: 'b.ts', line: 3, text: 'x' },
        { path: 'src/a.ts', line: 1, text: 'y' },
        { path: 'b.ts', line: 9, text: 'z' },
      ],
      '/p',
    );

    const groups = groupHits(hits);

    expect(groups.map((group) => [group.name, group.hits.map((hit) => hit.line)])).toEqual([
      ['b.ts', [3, 9]],
      ['a.ts', [1]],
    ]);
  });

  it('keeps a short lead-in before the hit and marks it clipped', () => {
    const hit = { path: '/p/a', line: 1, text: 'const value = findTheNeedle();', start: 21, end: 27 };

    expect(previewHit(hit)).toEqual({ clipped: true, before: 'findThe', match: 'Needle', after: '();' });
  });

  it('does not clip hits near the start of the line', () => {
    expect(previewHit({ path: '/p/a', line: 1, text: 'abc match', start: 4, end: 9 })).toEqual({
      clipped: false,
      before: 'abc ',
      match: 'match',
      after: '',
    });
  });

  it('survives offsets outside the line', () => {
    expect(previewHit({ path: '/p/a', line: 1, text: 'abc', start: 10, end: 2 })).toEqual({
      clipped: false,
      before: 'abc',
      match: '',
      after: '',
    });
  });

  it('converts 1-based search lines to 0-based editor lines', () => {
    expect(editorLine(1)).toBe(0);
    expect(editorLine(0)).toBe(0);
    expect(editorLine(42)).toBe(41);
    expect(editorLine(undefined)).toBeUndefined();
  });
});
