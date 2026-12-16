/*
 * Studio keyboard shortcuts: one list, used by the shortcut handler, the
 * shortcuts sheet (?) and the hints in the command palette, so what the
 * sheet says is always what the keys do.
 *
 * Keys are written as tokens: 'mod' is ⌘ on a Mac and Ctrl elsewhere;
 * a space separates keys pressed one after the other ("g p").
 */

import { isAdminRole } from './roles';

export type ShortcutId =
  | 'palette'
  | 'shortcuts'
  | 'new-project'
  | 'toggle-menu'
  | 'toggle-theme'
  | 'search-page'
  | 'go-home'
  | 'go-projects'
  | 'go-hub'
  | 'go-apps'
  | 'go-team'
  | 'go-settings'
  | 'send'
  | 'new-line'
  | 'terminal';

export interface ShortcutDef {
  id: ShortcutId;
  group: 'General' | 'Go to' | 'In a project';
  label: string;

  /** Each entry is one chord, e.g. ['mod', 'k'] or, for sequences, two chords. */
  keys: string[][];
}

export const SHORTCUTS: ShortcutDef[] = [
  { id: 'palette', group: 'General', label: 'Search and run anything', keys: [['mod', 'k']] },
  { id: 'shortcuts', group: 'General', label: 'Show keyboard shortcuts', keys: [['?']] },
  { id: 'new-project', group: 'General', label: 'New project', keys: [['n']] },
  { id: 'toggle-menu', group: 'General', label: 'Collapse or expand the menu', keys: [['mod', '\\']] },
  { id: 'toggle-theme', group: 'General', label: 'Switch light / dark', keys: [['mod', 'alt', 'shift', 'd']] },
  { id: 'search-page', group: 'General', label: 'Search this list', keys: [['/']] },
  { id: 'go-home', group: 'Go to', label: 'Home', keys: [['g'], ['h']] },
  { id: 'go-projects', group: 'Go to', label: 'Projects', keys: [['g'], ['p']] },
  { id: 'go-hub', group: 'Go to', label: 'Hub', keys: [['g'], ['b']] },
  { id: 'go-apps', group: 'Go to', label: 'Apps', keys: [['g'], ['a']] },
  { id: 'go-team', group: 'Go to', label: 'Team', keys: [['g'], ['t']] },
  { id: 'go-settings', group: 'Go to', label: 'Settings', keys: [['g'], ['s']] },
  { id: 'send', group: 'In a project', label: 'Send your message', keys: [['enter']] },
  { id: 'new-line', group: 'In a project', label: 'New line in the message', keys: [['shift', 'enter']] },
  { id: 'terminal', group: 'In a project', label: 'Show or hide the terminal', keys: [['mod', '`']] },
];

/** Where each "g …" sequence goes. */
export const GO_TO: Record<string, string> = {
  h: '/',
  p: '/projects',
  b: '/hub',
  a: '/apps',
  t: '/team',
  s: '/settings',
};

/** Team is for the owner and admins; members are neither shown its keys nor sent there. */
export function shortcutsFor(role: string | null | undefined): ShortcutDef[] {
  return isAdminRole(role) ? SHORTCUTS : SHORTCUTS.filter((item) => item.id !== 'go-team');
}

/** Where each "g …" sequence goes for someone with this role. */
export function goTargets(role: string | null | undefined): Record<string, string> {
  const { t: team, ...rest } = GO_TO;

  return isAdminRole(role) ? { ...rest, t: team } : rest;
}

/*
 * The server cannot know the visitor's keyboard, so server HTML (and the
 * browser's first render, which must match it) shows Mac keys; the page
 * switches to Ctrl names once it runs on another system (see useIsMac).
 */
export const SERVER_MAC_KEYS = true;

export function isMacPlatform(platform: string | undefined): boolean {
  return /mac|iphone|ipad|ipod/i.test(platform ?? '');
}

const MAC_GLYPHS: Record<string, string> = { mod: '⌘', alt: '⌥', shift: '⇧', ctrl: '⌃', enter: '↵' };
const OTHER_NAMES: Record<string, string> = { mod: 'Ctrl', alt: 'Alt', shift: 'Shift', ctrl: 'Ctrl', enter: 'Enter' };

/** One key token as shown on a keycap. */
export function keyLabel(token: string, mac: boolean): string {
  const table = mac ? MAC_GLYPHS : OTHER_NAMES;

  return table[token] ?? (token.length === 1 ? token.toUpperCase() : token);
}

/** A whole shortcut as plain text, e.g. "⌘K" or "G then P". */
export function shortcutText(id: ShortcutId, mac: boolean): string {
  const def = SHORTCUTS.find((item) => item.id === id);

  if (!def) {
    return '';
  }

  return def.keys.map((chord) => chord.map((token) => keyLabel(token, mac)).join(mac ? '' : '+')).join(' then ');
}

/** True when a key press is someone typing, so single-letter shortcuts must stay quiet. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== 'string') {
    return false;
  }

  const element = target as HTMLElement;
  const tag = element.tagName.toLowerCase();

  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    return true;
  }

  if (element.isContentEditable) {
    return true;
  }

  // CodeMirror, xterm and other editors mark their surfaces with these roles/classes.
  return Boolean(element.closest?.('[contenteditable="true"], .cm-editor, .xterm, [role="textbox"]'));
}
