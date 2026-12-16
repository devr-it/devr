import { describe, expect, it } from 'vitest';
import { HIDDEN_CURSOR, terminalOptions, themeOverrides } from './terminal-options';

describe('themeOverrides', () => {
  it('hides the cursor only for read-only terminals', () => {
    expect(themeOverrides(true)).toEqual({ cursor: HIDDEN_CURSOR });
    expect(themeOverrides(false)).toEqual({});
    expect(themeOverrides(undefined)).toEqual({});
  });
});

describe('terminalOptions', () => {
  it('blocks typing in a read-only terminal and keeps the given theme', () => {
    const theme = { background: '#111' };

    expect(terminalOptions(true, theme)).toMatchObject({ disableStdin: true, theme });
    expect(terminalOptions(undefined, theme).disableStdin).toBe(false);
  });

  it('converts bare newlines and keeps a bounded scrollback', () => {
    expect(terminalOptions(false, {})).toMatchObject({ convertEol: true, scrollback: 1000, fontSize: 12 });
  });
});
