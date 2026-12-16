import { describe, expect, it } from 'vitest';
import { phraseMatches } from './dialog-logic';

describe('phraseMatches', () => {
  it('needs nothing when no phrase is asked for', () => {
    expect(phraseMatches('', undefined)).toBe(true);
    expect(phraseMatches('', '')).toBe(true);
  });

  it('needs the exact phrase, ignoring outer spaces', () => {
    expect(phraseMatches('my-app', 'my-app')).toBe(true);
    expect(phraseMatches('  my-app ', 'my-app')).toBe(true);
    expect(phraseMatches('My-App', 'my-app')).toBe(false);
    expect(phraseMatches('my-ap', 'my-app')).toBe(false);
  });
});
