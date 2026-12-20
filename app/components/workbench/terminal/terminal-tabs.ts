import type { TerminalCommandRecord } from '~/lib/stores/terminal/terminalContext';

/*
 * Tab bookkeeping for the terminal panel, free of React so it can be tested.
 *
 * Tab 0 is the build terminal, where Devr runs its commands; it is always
 * there and cannot be closed. Up to EXTRA_TERMINAL_LIMIT more tabs can be
 * opened. Every tab keeps its number for its whole life, so closing one never
 * renames or remounts the others.
 */

export const BUILD_TAB = 0;
export const EXTRA_TERMINAL_LIMIT = 3;

export interface TabsState {
  /** Open tabs, in the order they are shown; always starts with BUILD_TAB. */
  tabs: number[];
  active: number;
}

export const initialTabs: TabsState = { tabs: [BUILD_TAB], active: BUILD_TAB };

export function tabName(tab: number) {
  return tab === BUILD_TAB ? 'Terminal' : `Terminal ${tab}`;
}

export function canOpenTab(state: TabsState) {
  return state.tabs.length - 1 < EXTRA_TERMINAL_LIMIT;
}

/** Opens a tab with the lowest free number and makes it active. */
export function openTab(state: TabsState): TabsState {
  if (!canOpenTab(state)) {
    return state;
  }

  let tab = 1;

  while (state.tabs.includes(tab)) {
    tab++;
  }

  return { tabs: [...state.tabs, tab], active: tab };
}

/** Closes a tab; when it was active, the tab to its left becomes active. */
export function closeTab(state: TabsState, tab: number): TabsState {
  const at = state.tabs.indexOf(tab);

  if (tab === BUILD_TAB || at === -1) {
    return state;
  }

  const tabs = state.tabs.filter((open) => open !== tab);
  const active = state.active === tab ? state.tabs[at - 1] : state.active;

  return { tabs, active };
}

export function selectTab(state: TabsState, tab: number): TabsState {
  return state.tabs.includes(tab) ? { ...state, active: tab } : state;
}

/** The build tab offers every recorded command; other tabs only their own. */
export function commandsForTab(history: TerminalCommandRecord[], tab: number) {
  if (tab === BUILD_TAB) {
    return history;
  }

  const name = tabName(tab);

  return history.filter((record) => record.terminalName === name);
}

/** The most recent command, when it failed. */
export function latestFailure(commands: TerminalCommandRecord[]) {
  const [latest] = commands;
  return latest && latest.exitCode !== 0 ? latest : undefined;
}

export const RECENT_LINES = 100;

/** The text to attach from a terminal's scrollback: its last lines or all of it. */
export function scrollbackText(lines: string[], scope: 'last-lines' | 'session') {
  return (scope === 'last-lines' ? lines.slice(-RECENT_LINES) : lines).join('\n');
}
