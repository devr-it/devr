import type { ITerminalInitOnlyOptions, ITerminalOptions, ITheme } from '@xterm/xterm';

/** A fully transparent cursor, so a read-only terminal shows no caret. */
export const HIDDEN_CURSOR = '#00000000';

/** The theme overrides for a terminal: read-only ones hide the cursor. */
export function themeOverrides(readonly?: boolean): ITheme {
  return readonly ? { cursor: HIDDEN_CURSOR } : {};
}

/** How every workbench terminal is created. */
export function terminalOptions(
  readonly: boolean | undefined,
  theme: ITheme,
): ITerminalOptions & ITerminalInitOnlyOptions {
  return {
    theme,
    disableStdin: Boolean(readonly),
    cursorBlink: true,
    convertEol: true,
    fontSize: 12,
    fontFamily: 'Menlo, courier-new, courier, monospace',
    scrollback: 1000,
    allowProposedApi: true,
    rightClickSelectsWord: true,
  };
}
