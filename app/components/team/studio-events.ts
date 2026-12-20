/*
 * Window events that open Studio-wide overlays from anywhere (rail, palette,
 * shortcuts sheet, help links) without the pieces importing each other.
 */

export const OPEN_PALETTE_EVENT = 'devr:open-palette';
export const OPEN_SHORTCUTS_EVENT = 'devr:open-shortcuts';
export const OPEN_HELP_EVENT = 'devr:open-help';

/** Asks the open project's workspace to show or hide its terminal. */
export const TOGGLE_TERMINAL_EVENT = 'devr:toggle-terminal';

export function openCommandPalette() {
  window.dispatchEvent(new Event(OPEN_PALETTE_EVENT));
}

export function openShortcutsSheet() {
  window.dispatchEvent(new Event(OPEN_SHORTCUTS_EVENT));
}

export function openHelp() {
  window.dispatchEvent(new Event(OPEN_HELP_EVENT));
}
