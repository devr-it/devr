import { beforeAll, describe, expect, it, vi } from 'vitest';

type ThemeModule = typeof import('./theme');

let mod: ThemeModule;

const values: Record<string, string> = {};

beforeAll(async () => {
  // The module reads the root element's computed style when it loads.
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (name: string) => values[name] ?? '' }));
  mod = await import('./theme');
});

describe('terminal theme', () => {
  it('maps every key to its custom property', () => {
    const tokens = new Map(mod.terminalThemeTokens());

    expect(tokens.get('cursor')).toBe('--devr-elements-terminal-cursorColor');
    expect(tokens.get('selectionInactiveBackground')).toBe(
      '--devr-elements-terminal-selection-backgroundColorInactive',
    );
    expect(tokens.get('scrollbarSliderActiveBackground')).toBe('--modern-scrollbar-thumb-backgroundHover');
    expect(tokens.get('brightCyan')).toBe('--devr-elements-terminal-color-brightCyan');
    expect(tokens.size).toBe(7 + 3 + 16);
  });

  it('leaves empty properties unset and applies overrides last', () => {
    const theme = mod.buildTerminalTheme((name) => (name.endsWith('textColor') ? '#fff' : ''), { cursor: '#000' });

    expect(theme.foreground).toBe('#fff');
    expect(theme.background).toBeUndefined();
    expect(theme.cursor).toBe('#000');
  });

  it('reads the live page values', () => {
    values['--devr-elements-terminal-color-red'] = '#f00';
    expect(mod.getTerminalTheme().red).toBe('#f00');
    values['--devr-elements-terminal-color-red'] = '#e00';
    expect(mod.getTerminalTheme().red).toBe('#e00');
  });
});
