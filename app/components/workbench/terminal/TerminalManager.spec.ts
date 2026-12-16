import { describe, expect, it } from 'vitest';
import { isPasteChord } from './TerminalManager';

describe('isPasteChord', () => {
  it('accepts Ctrl+V and Cmd+V', () => {
    expect(isPasteChord({ key: 'v', ctrlKey: true, metaKey: false })).toBe(true);
    expect(isPasteChord({ key: 'v', ctrlKey: false, metaKey: true })).toBe(true);
  });

  it('ignores a bare v and other chords', () => {
    expect(isPasteChord({ key: 'v', ctrlKey: false, metaKey: false })).toBe(false);
    expect(isPasteChord({ key: 'c', ctrlKey: true, metaKey: false })).toBe(false);
  });
});
