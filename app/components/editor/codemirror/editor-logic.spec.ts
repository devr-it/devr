import { describe, expect, it } from 'vitest';
import {
  offsetForLine,
  planScroll,
  READ_ONLY_LOCKED,
  READ_ONLY_WHILE_GENERATING,
  readOnlyReason,
  showsReadOnlyNotice,
} from './editor-logic';

describe('planScroll', () => {
  it('does nothing without a request', () => {
    expect(planScroll(undefined, 10)).toEqual({ kind: 'none' });
    expect(planScroll({}, 10)).toEqual({ kind: 'none' });
  });

  it('prefers a line over pixel offsets', () => {
    expect(planScroll({ line: 3, column: 2, top: 100 }, 10)).toEqual({ kind: 'cursor', line: 3, column: 2 });
  });

  it('defaults the column to the start of the line and never goes negative', () => {
    expect(planScroll({ line: 0 }, 1)).toEqual({ kind: 'cursor', line: 0, column: 0 });
    expect(planScroll({ line: 0, column: -4 }, 1)).toEqual({ kind: 'cursor', line: 0, column: 0 });
  });

  it('reports a line past the end instead of clamping it', () => {
    expect(planScroll({ line: 10 }, 10)).toEqual({ kind: 'out-of-range', line: 10, lineCount: 10 });
    expect(planScroll({ line: -1 }, 10).kind).toBe('out-of-range');
  });

  it('fills a missing offset axis with zero', () => {
    expect(planScroll({ top: 40 }, 1)).toEqual({ kind: 'offset', top: 40, left: 0 });
    expect(planScroll({ left: 7 }, 1)).toEqual({ kind: 'offset', top: 0, left: 7 });
  });
});

describe('offsetForLine', () => {
  it('keeps the column inside the line', () => {
    expect(offsetForLine(10, 5, 2)).toBe(12);
    expect(offsetForLine(10, 5, 99)).toBe(15);
    expect(offsetForLine(10, 5, -3)).toBe(10);
  });
});

describe('readOnlyReason', () => {
  it('allows typing in an editable text file', () => {
    expect(readOnlyReason({ editable: true, isBinary: false, locked: false })).toBeNull();
  });

  it('explains a non-editable editor as the AI being busy', () => {
    expect(readOnlyReason({ editable: false, isBinary: false, locked: false })).toBe(READ_ONLY_WHILE_GENERATING);
    expect(readOnlyReason({ editable: true, isBinary: true, locked: false })).toBe(READ_ONLY_WHILE_GENERATING);
  });

  it('names the lock whenever the file is locked', () => {
    expect(readOnlyReason({ editable: true, isBinary: false, locked: true })).toBe(READ_ONLY_LOCKED);
    expect(readOnlyReason({ editable: false, isBinary: false, locked: true })).toBe(READ_ONLY_LOCKED);
  });
});

describe('showsReadOnlyNotice', () => {
  it('lets Escape dismiss the notice', () => {
    expect(showsReadOnlyNotice('Escape')).toBe(false);
    expect(showsReadOnlyNotice('a')).toBe(true);
  });
});
