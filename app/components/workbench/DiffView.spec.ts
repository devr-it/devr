import { describe, expect, it } from 'vitest';
import { diffRows, recordVersion } from './DiffView';

describe('diff rows', () => {
  it('numbers both sides and marks added and removed lines', () => {
    expect(diffRows('a\nb\nc\n', 'a\nB\nc\nd\n')).toEqual([
      { kind: 'same', text: 'a', before: 1, after: 1 },
      { kind: 'removed', text: 'b', before: 2 },
      { kind: 'added', text: 'B', after: 2 },
      { kind: 'same', text: 'c', before: 3, after: 3 },
      { kind: 'added', text: 'd', after: 4 },
    ]);
  });

  it('ignores Windows line endings', () => {
    expect(diffRows('a\r\nb', 'a\nb')?.every((row) => row.kind === 'same')).toBe(true);
  });

  it('refuses binary or very large content', () => {
    expect(diffRows('\x00\x01', 'x')).toBeNull();
    expect(diffRows('a'.repeat(1_000_001), 'a')).toBeNull();
  });
});

describe('file history', () => {
  it('starts only once the file differs from where it began', () => {
    expect(recordVersion(undefined, 'x', 'x\n')).toBeNull();

    const first = recordVersion(undefined, 'x', 'y');
    expect(first).toMatchObject({ originalContent: 'x', versions: [{ content: 'y' }], changeSource: 'auto-save' });
  });

  it('adds a version per new content, keeps the start, and keeps the last ten', () => {
    let history = recordVersion(undefined, 'start', 'v0')!;

    expect(recordVersion(history, 'ignored', 'v0')).toBeNull();

    for (let index = 1; index <= 12; index++) {
      history = recordVersion(history, 'ignored', `v${index}`)!;
    }

    expect(history.originalContent).toBe('start');
    expect(history.versions.map((version) => version.content)).toEqual(
      Array.from({ length: 10 }, (_, index) => `v${index + 3}`),
    );
  });
});
