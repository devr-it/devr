import type { ITheme } from '@xterm/xterm';

/*
 * xterm.js takes concrete colours, so the terminal palette is read from the
 * page's CSS custom properties each time a theme is built. Every terminal
 * token lives under one prefix; the scrollbar reuses the app scrollbar tokens.
 */

/*
 * xterm theme key → custom property. The names are written out in full so the
 * variables check in app/styles can see that each one is read.
 */
const THEME_TOKENS: ReadonlyArray<readonly [keyof ITheme, string]> = [
  ['cursor', '--devr-elements-terminal-cursorColor'],
  ['cursorAccent', '--devr-elements-terminal-cursorColorAccent'],
  ['foreground', '--devr-elements-terminal-textColor'],
  ['background', '--devr-elements-terminal-backgroundColor'],
  ['selectionBackground', '--devr-elements-terminal-selection-backgroundColor'],
  ['selectionForeground', '--devr-elements-terminal-selection-textColor'],
  ['selectionInactiveBackground', '--devr-elements-terminal-selection-backgroundColorInactive'],
  ['scrollbarSliderBackground', '--modern-scrollbar-thumb-background'],
  ['scrollbarSliderHoverBackground', '--modern-scrollbar-thumb-backgroundHover'],
  ['scrollbarSliderActiveBackground', '--modern-scrollbar-thumb-backgroundHover'],
  ['black', '--devr-elements-terminal-color-black'],
  ['red', '--devr-elements-terminal-color-red'],
  ['green', '--devr-elements-terminal-color-green'],
  ['yellow', '--devr-elements-terminal-color-yellow'],
  ['blue', '--devr-elements-terminal-color-blue'],
  ['magenta', '--devr-elements-terminal-color-magenta'],
  ['cyan', '--devr-elements-terminal-color-cyan'],
  ['white', '--devr-elements-terminal-color-white'],
  ['brightBlack', '--devr-elements-terminal-color-brightBlack'],
  ['brightRed', '--devr-elements-terminal-color-brightRed'],
  ['brightGreen', '--devr-elements-terminal-color-brightGreen'],
  ['brightYellow', '--devr-elements-terminal-color-brightYellow'],
  ['brightBlue', '--devr-elements-terminal-color-brightBlue'],
  ['brightMagenta', '--devr-elements-terminal-color-brightMagenta'],
  ['brightCyan', '--devr-elements-terminal-color-brightCyan'],
  ['brightWhite', '--devr-elements-terminal-color-brightWhite'],
];

/** Every (theme key, custom property) pair the terminal theme is built from. */
export function terminalThemeTokens(): Array<[keyof ITheme, string]> {
  return THEME_TOKENS.map(([key, name]): [keyof ITheme, string] => [key, name]);
}

/** Builds a theme from a property reader; empty values are left unset so xterm keeps its default. */
export function buildTerminalTheme(read: (property: string) => string, overrides?: ITheme): ITheme {
  const theme: Record<string, string | undefined> = {};

  for (const [key, property] of terminalThemeTokens()) {
    theme[key] = read(property) || undefined;
  }

  return { ...(theme as ITheme), ...overrides };
}

const rootStyle = getComputedStyle(document.documentElement);

/** The terminal theme for the page's current colours, with optional overrides on top. */
export function getTerminalTheme(overrides?: ITheme): ITheme {
  return buildTerminalTheme((property) => rootStyle.getPropertyValue(property), overrides);
}
