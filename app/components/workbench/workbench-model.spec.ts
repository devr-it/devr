import { describe, expect, it } from 'vitest';
import {
  changedFileIcon,
  diffStats,
  filterChangedFiles,
  foldVisualChange,
  isOverlayView,
  menuActions,
  paneOffset,
  projectIdFromPath,
  VIEW_TABS,
  type MenuContext,
} from './workbench-model';
import type { FileHistory } from '~/types/actions';

const history = (before: string, after: string): FileHistory => ({
  originalContent: before,
  lastModified: 0,
  changes: [],
  versions: [{ timestamp: 0, content: after }],
});

describe('tabs and panes', () => {
  it('offers Preview, Code, Changes, Data and Settings in that order', () => {
    const tabs = [VIEW_TABS.left, VIEW_TABS.middle, VIEW_TABS.right, ...(VIEW_TABS.extra ?? [])];
    expect(tabs.map((tab) => tab?.text)).toEqual(['Preview', 'Code', 'Changes', 'Data', 'Settings']);
  });

  it('puts the selected pane on screen and parks the rest to their side', () => {
    expect(paneOffset('code', 'code')).toBe('0%');
    expect(paneOffset('diff', 'code')).toBe('100%');
    expect(paneOffset('preview', 'code')).toBe('100%');

    expect(paneOffset('code', 'diff')).toBe('-100%');
    expect(paneOffset('diff', 'diff')).toBe('0%');

    expect(paneOffset('diff', 'preview')).toBe('-100%');
    expect(paneOffset('preview', 'preview')).toBe('0%');
  });

  it('opens Data and Settings over the panes', () => {
    expect(isOverlayView('data')).toBe(true);
    expect(isOverlayView('settings')).toBe(true);
    expect(isOverlayView('preview')).toBe(false);
    expect(paneOffset('preview', 'settings')).toBe('100%');
  });
});

describe('diffStats', () => {
  it('counts added and removed lines without counting the final newline as a line', () => {
    expect(diffStats(history('a\nb\nc\n', 'a\nB\nc\nd\n'))).toEqual({ additions: 2, deletions: 1 });
  });

  it('ignores line-ending and whitespace-only differences', () => {
    expect(diffStats(history('a\r\nb\r\n', 'a\nb\n'))).toEqual({ additions: 0, deletions: 0 });
    expect(diffStats(history('a\nb\n', 'a  \nb\n'))).toEqual({ additions: 0, deletions: 0 });
  });

  it('shows nothing for a file with no recorded original', () => {
    expect(diffStats(history('', 'new\nfile\n'))).toEqual({ additions: 0, deletions: 0 });
  });

  it('counts a fully cleared file as deletions', () => {
    expect(diffStats(history('one\ntwo\n', ''))).toEqual({ additions: 0, deletions: 2 });
  });
});

describe('changed files list', () => {
  it('picks an icon by language, with a plain file icon otherwise', () => {
    expect(changedFileIcon('tsx')).toBe('i-ph:file-js');
    expect(changedFileIcon('scss')).toBe('i-ph:paint-brush');
    expect(changedFileIcon('json')).toBe('i-ph:brackets-curly');
    expect(changedFileIcon('rust')).toBe('i-ph:file-text');
  });

  it('filters by any part of the path, ignoring case', () => {
    const entries: [string, number][] = [
      ['/home/project/src/App.tsx', 1],
      ['/home/project/src/styles/app.css', 2],
      ['/home/project/README.md', 3],
    ];

    expect(filterChangedFiles(entries, 'APP').map(([, id]) => id)).toEqual([1, 2]);
    expect(filterChangedFiles(entries, ' ')).toBe(entries);
    expect(filterChangedFiles(entries, 'nothing')).toEqual([]);
  });
});

describe('foldVisualChange', () => {
  const change = (before: string, after: string, at: number) => ({
    path: '/home/project/src/App.tsx',
    before,
    after,
    label: 'Changed colour',
    at,
  });

  it('records the first edit against the file as it was', () => {
    const next = foldVisualChange({}, change('red', 'blue', 1));
    const file = next['/home/project/src/App.tsx'];

    expect(file).toMatchObject({ originalContent: 'red', lastModified: 1, changeSource: 'user' });
    expect(file.versions).toEqual([{ timestamp: 1, content: 'blue' }]);
  });

  it('keeps the original across later edits and only the last ten versions', () => {
    let state: Record<string, FileHistory> = {};

    for (let index = 0; index < 12; index++) {
      state = foldVisualChange(state, change(`v${index}`, `v${index + 1}`, index));
    }

    const file = state['/home/project/src/App.tsx'];
    expect(file.originalContent).toBe('v0');
    expect(file.versions).toHaveLength(10);
    expect(file.versions.at(-1)?.content).toBe('v12');
  });

  it('leaves other files alone', () => {
    const other = history('x', 'y');
    const next = foldVisualChange({ '/other.ts': other }, change('a', 'b', 1));

    expect(next['/other.ts']).toBe(other);
  });
});

it('reads the project id from a chat address', () => {
  expect(projectIdFromPath('/chat/abc-123')).toBe('abc-123');
  expect(projectIdFromPath('/chat/abc?x=1')).toBe('abc');
  expect(projectIdFromPath('/settings')).toBeUndefined();
});

describe('menuActions', () => {
  const base: MenuContext = {
    desktop: false,
    folderName: null,
    saving: false,
    syncing: false,
    streaming: false,
    hasProject: true,
  };

  const ids = (context: Partial<MenuContext>) => menuActions({ ...base, ...context }).map((action) => action.id);

  it('offers downloads, exports, activity and folder sync in the browser', () => {
    expect(ids({})).toEqual(['download-zip', 'export-markdown', 'backup-chat', 'activity', 'sync-folder']);
  });

  it('saves to the computer instead of syncing in the desktop app', () => {
    expect(ids({ desktop: true })).toEqual([
      'save-to-computer',
      'open-folder',
      'download-zip',
      'export-markdown',
      'backup-chat',
      'activity',
    ]);
  });

  it('names the remembered folder and offers another', () => {
    const actions = menuActions({ ...base, desktop: true, folderName: 'my-app' });

    expect(actions[0].label).toBe('Save to “my-app”');
    expect(actions[1]).toMatchObject({ id: 'save-elsewhere', label: 'Save to another folder…' });
  });

  it('hides activity for a project that was never saved', () => {
    expect(ids({ hasProject: false })).not.toContain('activity');
  });

  it('blocks saving and syncing while files are being written', () => {
    const browser = menuActions({ ...base, streaming: true });
    expect(browser.find((action) => action.id === 'sync-folder')?.disabled).toBe(true);
    expect(browser.find((action) => action.id === 'download-zip')?.disabled).toBeFalsy();

    const desktop = menuActions({ ...base, desktop: true, folderName: 'f', saving: true });
    expect(desktop[0]).toMatchObject({ label: 'Saving…', disabled: true, icon: 'i-ph:spinner animate-spin' });
    expect(desktop[1].disabled).toBe(true);
  });

  it('shows progress while syncing', () => {
    const sync = menuActions({ ...base, syncing: true }).at(-1);
    expect(sync).toMatchObject({ label: 'Syncing…', disabled: true });
  });
});
