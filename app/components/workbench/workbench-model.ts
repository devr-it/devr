// @unocss-include
import { diffLines } from 'diff';
import type { SliderOptions } from '~/components/ui/Slider';
import type { VisualFileChange } from '~/lib/stores/workspace/visual-edits';
import type { WorkbenchViewType } from '~/lib/stores/workspace/workbench';
import type { FileHistory } from '~/types/actions';

/*
 * The app panel's decisions, free of React: its tabs, where each pane slides,
 * what a changed file shows, and which actions the ⋯ menu offers.
 */

export const VIEW_TABS: SliderOptions<WorkbenchViewType> = {
  left: { value: 'preview', text: 'Preview' },
  middle: { value: 'code', text: 'Code' },
  right: { value: 'diff', text: 'Changes' },
  extra: [
    { value: 'data', text: 'Data' },
    { value: 'settings', text: 'Settings' },
  ],
};

/** The sliding panes, left to right. Data and Settings cover them instead of sliding. */
export type SlidingPane = 'code' | 'diff' | 'preview';

/**
 * Horizontal offset of a pane: on screen when selected, otherwise off to the
 * side it sits on relative to the selection (Code left, Changes middle, Preview right).
 */
export function paneOffset(pane: SlidingPane, selected: WorkbenchViewType): '0%' | '-100%' | '100%' {
  if (pane === selected) {
    return '0%';
  }

  if (pane === 'code') {
    return '-100%';
  }

  if (pane === 'preview') {
    return '100%';
  }

  return selected === 'code' ? '100%' : '-100%';
}

/** Data and Settings open over the panes. */
export function isOverlayView(view: WorkbenchViewType): view is 'data' | 'settings' {
  return view === 'data' || view === 'settings';
}

function countLines(text: string): number {
  if (!text) {
    return 0;
  }

  const body = text.endsWith('\n') ? text.slice(0, -1) : text;

  return body.split('\n').length;
}

/** Lines added and removed since the file's first recorded version (whitespace changes ignored). */
export function diffStats(history: FileHistory): { additions: number; deletions: number } {
  if (!history.originalContent) {
    return { additions: 0, deletions: 0 };
  }

  const before = history.originalContent.replace(/\r\n/g, '\n');
  const after = (history.versions.at(-1)?.content ?? '').replace(/\r\n/g, '\n');

  if (before === after) {
    return { additions: 0, deletions: 0 };
  }

  let additions = 0;
  let deletions = 0;

  for (const part of diffLines(before, after, { ignoreWhitespace: true })) {
    if (part.added) {
      additions += countLines(part.value);
    } else if (part.removed) {
      deletions += countLines(part.value);
    }
  }

  return { additions, deletions };
}

const ICON_BY_LANGUAGE: Record<string, string> = {
  typescript: 'i-ph:file-js',
  javascript: 'i-ph:file-js',
  jsx: 'i-ph:file-js',
  tsx: 'i-ph:file-js',
  css: 'i-ph:paint-brush',
  scss: 'i-ph:paint-brush',
  less: 'i-ph:paint-brush',
  html: 'i-ph:code',
  json: 'i-ph:brackets-curly',
  markdown: 'i-ph:article',
  sql: 'i-ph:database',
  dockerfile: 'i-ph:cube',
  shell: 'i-ph:terminal',
};

/** The icon beside a changed file, by its language. */
export function changedFileIcon(language: string): string {
  return ICON_BY_LANGUAGE[language] ?? 'i-ph:file-text';
}

/** Changed files whose path contains the query (any case); all of them for an empty query. */
export function filterChangedFiles<T>(entries: [string, T][], query: string): [string, T][] {
  const needle = query.trim().toLowerCase();

  if (!needle) {
    return entries;
  }

  return entries.filter(([path]) => path.toLowerCase().includes(needle));
}

const KEPT_VERSIONS = 10;

/** Folds a visual edit from the preview into the Changes history, keeping the last ten versions per file. */
export function foldVisualChange(
  history: Record<string, FileHistory>,
  change: VisualFileChange,
): Record<string, FileHistory> {
  const known = history[change.path];
  const originalContent = known?.originalContent ?? change.before;

  return {
    ...history,
    [change.path]: {
      originalContent,
      lastModified: change.at,
      changes: diffLines(originalContent, change.after),
      versions: [...(known?.versions ?? []), { timestamp: change.at, content: change.after }].slice(-KEPT_VERSIONS),
      changeSource: 'user',
    },
  };
}

/** The project id in a /chat/<id> address, if any. */
export function projectIdFromPath(pathname: string): string | undefined {
  return pathname.match(/^\/chat\/([^/?#]+)/)?.[1];
}

export type MenuActionId =
  | 'save-to-computer'
  | 'save-elsewhere'
  | 'open-folder'
  | 'download-zip'
  | 'export-markdown'
  | 'backup-chat'
  | 'activity'
  | 'sync-folder';

export interface MenuAction {
  id: MenuActionId;
  icon: string;
  label: string;
  disabled?: boolean;
}

export interface MenuContext {
  /** Running in the Devr desktop app, which can write to the computer's disk. */
  desktop: boolean;

  /** The folder this project was last saved to on this computer. */
  folderName: string | null;
  saving: boolean;
  syncing: boolean;

  /** The AI is writing files; saving now would catch them half-done. */
  streaming: boolean;

  /** The project has been saved, so it has an activity history. */
  hasProject: boolean;
}

/** The ⋯ menu's entries. The desktop app saves to disk; the browser syncs to a picked folder instead. */
export function menuActions(context: MenuContext): MenuAction[] {
  const { desktop, folderName, saving, syncing, streaming, hasProject } = context;
  const actions: MenuAction[] = [];

  if (desktop) {
    actions.push({
      id: 'save-to-computer',
      icon: saving ? 'i-ph:spinner animate-spin' : 'i-ph:floppy-disk',
      label: saving ? 'Saving…' : folderName ? `Save to “${folderName}”` : 'Save to my computer',
      disabled: saving || streaming,
    });

    if (folderName) {
      actions.push({
        id: 'save-elsewhere',
        icon: 'i-ph:folder-simple-plus',
        label: 'Save to another folder…',
        disabled: saving || streaming,
      });
    }

    actions.push({ id: 'open-folder', icon: 'i-ph:folder-open', label: 'Open a folder from my computer' });
  }

  actions.push(
    { id: 'download-zip', icon: 'i-ph:download-simple', label: 'Download code (.zip)' },
    { id: 'export-markdown', icon: 'i-ph:markdown-logo', label: 'Export as markdown (.md)' },
    { id: 'backup-chat', icon: 'i-ph:chat-text', label: 'Back up chat (.json)' },
  );

  if (hasProject) {
    actions.push({ id: 'activity', icon: 'i-ph:clock-counter-clockwise', label: 'Activity' });
  }

  if (!desktop) {
    actions.push({
      id: 'sync-folder',
      icon: syncing ? 'i-ph:spinner animate-spin' : 'i-ph:folder-simple-dashed',
      label: syncing ? 'Syncing…' : 'Sync files to a folder',
      disabled: syncing || streaming,
    });
  }

  return actions;
}
