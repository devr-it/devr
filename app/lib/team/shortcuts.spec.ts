import { describe, expect, it } from 'vitest';
import {
  GO_TO,
  goTargets,
  isMacPlatform,
  isTypingTarget,
  keyLabel,
  SERVER_MAC_KEYS,
  SHORTCUTS,
  shortcutsFor,
  shortcutText,
} from './shortcuts';

describe('studio shortcuts', () => {
  it('has unique ids and a key for every entry', () => {
    const ids = SHORTCUTS.map((item) => item.id);

    expect(new Set(ids).size).toBe(ids.length);

    for (const item of SHORTCUTS) {
      expect(item.keys.length).toBeGreaterThan(0);
      expect(item.keys.every((chord) => chord.length > 0)).toBe(true);
    }
  });

  it('never gives two shortcuts the same keys', () => {
    const combos = SHORTCUTS.map((item) => item.keys.map((chord) => chord.join('+')).join(' '));

    expect(new Set(combos).size).toBe(combos.length);
  });

  it('has a destination for every "g" sequence in the list', () => {
    for (const item of SHORTCUTS.filter((entry) => entry.group === 'Go to')) {
      expect(item.keys[0]).toEqual(['g']);
      expect(GO_TO[item.keys[1][0]]).toBeTruthy();
    }
  });

  it('keeps Team to the owner and admins, in the list and in where the keys go', () => {
    const ids = (role?: string) => shortcutsFor(role).map((item) => item.id);

    for (const role of ['owner', 'admin']) {
      expect(ids(role)).toContain('go-team');
      expect(goTargets(role)).toEqual(GO_TO);
    }

    for (const role of ['member', undefined]) {
      expect(ids(role)).not.toContain('go-team');
      expect(ids(role)).toHaveLength(SHORTCUTS.length - 1);
      expect(goTargets(role).t).toBeUndefined();
      expect(goTargets(role).p).toBe('/projects');
    }
  });

  it('shows Mac glyphs on a Mac and names elsewhere', () => {
    expect(shortcutText('palette', true)).toBe('⌘K');
    expect(shortcutText('palette', false)).toBe('Ctrl+K');
    expect(shortcutText('go-projects', true)).toBe('G then P');
    expect(keyLabel('shift', true)).toBe('⇧');
    expect(keyLabel('shift', false)).toBe('Shift');
  });

  it('renders the same labels on the server and while hydrating, whatever system the visitor uses', () => {
    // Server HTML and the first browser render use SERVER_MAC_KEYS; only after hydration does the label follow navigator.
    expect(SERVER_MAC_KEYS).toBe(true);
    expect(shortcutText('palette', SERVER_MAC_KEYS)).toBe('⌘K');
    expect(shortcutText('toggle-menu', SERVER_MAC_KEYS)).toBe('⌘\\');
  });

  it('detects Mac platforms', () => {
    expect(isMacPlatform('MacIntel')).toBe(true);
    expect(isMacPlatform('iPhone')).toBe(true);
    expect(isMacPlatform('Win32')).toBe(false);
    expect(isMacPlatform(undefined)).toBe(false);
  });

  it('treats inputs and editors as typing, not shortcuts', () => {
    const input = document.createElement('input');
    const div = document.createElement('div');
    const editor = document.createElement('div');
    const inner = document.createElement('span');

    editor.className = 'cm-editor';
    editor.appendChild(inner);

    expect(isTypingTarget(input)).toBe(true);
    expect(isTypingTarget(document.createElement('textarea'))).toBe(true);
    expect(isTypingTarget(inner)).toBe(true);
    expect(isTypingTarget(div)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});
