import { describe, expect, it } from 'vitest';
import { checkDescription, MAX_DESCRIPTION_LENGTH } from './chat-description';

describe('checkDescription', () => {
  it('reports no change, ignoring surrounding spaces', () => {
    expect(checkDescription('  Fuel app ', 'Fuel app')).toEqual({ kind: 'unchanged' });
    expect(checkDescription('', undefined)).toEqual({ kind: 'unchanged' });
  });

  it('accepts titles in any language, with emoji and punctuation, trimmed', () => {
    expect(checkDescription(' تطبيق الوقود 🚗 ', 'old')).toEqual({ kind: 'valid', description: 'تطبيق الوقود 🚗' });
    expect(checkDescription('Fleet: v2 / 50% off & more #1', 'old')).toEqual({
      kind: 'valid',
      description: 'Fleet: v2 / 50% off & more #1',
    });
  });

  it('rejects empty, overlong and multi-line titles', () => {
    expect(checkDescription('   ', 'old').kind).toBe('invalid');
    expect(checkDescription('x'.repeat(MAX_DESCRIPTION_LENGTH + 1), 'old').kind).toBe('invalid');
    expect(checkDescription('two\nlines', 'old')).toEqual({
      kind: 'invalid',
      message: 'Description must be a single line of text.',
    });
  });

  it('counts emoji as one character each', () => {
    expect(checkDescription('🚗'.repeat(MAX_DESCRIPTION_LENGTH), 'old').kind).toBe('valid');
  });
});
