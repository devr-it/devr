import { describe, expect, it } from 'vitest';
import {
  BUILD_TAB,
  canOpenTab,
  closeTab,
  commandsForTab,
  initialTabs,
  latestFailure,
  openTab,
  scrollbackText,
  selectTab,
  tabName,
} from './terminal-tabs';
import type { TerminalCommandRecord } from '~/lib/stores/terminal/terminalContext';

const record = (terminalName: string, exitCode = 0): TerminalCommandRecord => ({
  id: `${terminalName}-${exitCode}`,
  terminalName,
  command: 'ls',
  output: '',
  exitCode,
  createdAt: 0,
});

describe('terminal tabs', () => {
  it('starts with only the build terminal', () => {
    expect(initialTabs).toEqual({ tabs: [BUILD_TAB], active: BUILD_TAB });
    expect(tabName(BUILD_TAB)).toBe('Terminal');
    expect(tabName(2)).toBe('Terminal 2');
  });

  it('opens up to three extra terminals and activates each new one', () => {
    let state = initialTabs;

    for (let count = 1; count <= 3; count++) {
      expect(canOpenTab(state)).toBe(true);
      state = openTab(state);
      expect(state.active).toBe(count);
    }

    expect(state.tabs).toEqual([0, 1, 2, 3]);
    expect(canOpenTab(state)).toBe(false);
    expect(openTab(state)).toBe(state);
  });

  it('keeps the numbers of the remaining tabs and reuses the lowest free one', () => {
    const three = openTab(openTab(openTab(initialTabs)));
    const closed = closeTab(selectTab(three, 3), 1);

    expect(closed).toEqual({ tabs: [0, 2, 3], active: 3 });
    expect(openTab(closed)).toEqual({ tabs: [0, 2, 3, 1], active: 1 });
  });

  it('activates the tab to the left when the active tab closes', () => {
    const state = openTab(openTab(initialTabs));

    expect(closeTab(state, 2)).toEqual({ tabs: [0, 1], active: 1 });
    expect(closeTab(selectTab(state, 1), 1)).toEqual({ tabs: [0, 2], active: 0 });
  });

  it('never closes the build terminal and ignores unknown tabs', () => {
    const state = openTab(initialTabs);

    expect(closeTab(state, BUILD_TAB)).toBe(state);
    expect(closeTab(state, 7)).toBe(state);
    expect(selectTab(state, 7)).toBe(state);
  });
});

describe('commands offered to the chat', () => {
  const history = [record('Terminal 1', 2), record('Devr Terminal'), record('Terminal 2')];

  it('offers every command in the build terminal and only its own in the others', () => {
    expect(commandsForTab(history, BUILD_TAB)).toBe(history);
    expect(commandsForTab(history, 2)).toEqual([history[2]]);
    expect(commandsForTab(history, 3)).toEqual([]);
  });

  it('offers the latest command as an error only when it failed', () => {
    expect(latestFailure(history)).toBe(history[0]);
    expect(latestFailure(history.slice(1))).toBeUndefined();
    expect(latestFailure([])).toBeUndefined();
  });

  it('takes the last hundred lines or the whole scrollback', () => {
    const lines = Array.from({ length: 150 }, (_, index) => `line ${index}`);

    expect(scrollbackText(lines, 'last-lines').split('\n')).toEqual(lines.slice(50));
    expect(scrollbackText(lines, 'session').split('\n')).toHaveLength(150);
  });
});
