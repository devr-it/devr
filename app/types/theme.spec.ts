import { describe, expect, it } from 'vitest';
import {
  getThemeMode,
  LEGACY_THEME_KEYS,
  migrateStoredTheme,
  normalizeTheme,
  THEME_STORAGE_KEY,
  THEMES,
} from './theme';

function memoryStorage(initial: Record<string, string>) {
  const values = new Map(Object.entries(initial));

  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

describe('theme', () => {
  it('offers only light and dark', () => {
    expect(THEMES.map(({ id }) => id)).toEqual(['light', 'dark']);
  });

  it('folds retired presets into their mode', () => {
    expect(normalizeTheme('dark-nord')).toBe('dark');
    expect(normalizeTheme('dark-cyberpunk-2077')).toBe('dark');
    expect(normalizeTheme('light-solarized')).toBe('light');
    expect(normalizeTheme(' Dark ')).toBe('dark');
    expect(normalizeTheme('light')).toBe('light');
  });

  it('rejects values that are not themes', () => {
    expect(normalizeTheme('system')).toBeUndefined();
    expect(normalizeTheme('')).toBeUndefined();
    expect(normalizeTheme(null)).toBeUndefined();
    expect(getThemeMode('system')).toBe('light');
  });

  it('rewrites a stored preset to its mode and clears the old preset keys', () => {
    const storage = memoryStorage({
      [THEME_STORAGE_KEY]: 'dark-dracula',
      devr_theme_dark: 'dark-dracula',
      devr_interface_options: '{"cornerRadius":"round"}',
    });

    expect(migrateStoredTheme(storage)).toBe('dark');
    expect(storage.values.get(THEME_STORAGE_KEY)).toBe('dark');

    for (const key of LEGACY_THEME_KEYS) {
      expect(storage.values.has(key)).toBe(false);
    }
  });

  it('keeps a plain choice as it is', () => {
    const storage = memoryStorage({ [THEME_STORAGE_KEY]: 'light' });

    expect(migrateStoredTheme(storage)).toBe('light');
    expect(storage.values.get(THEME_STORAGE_KEY)).toBe('light');
  });

  it('drops an unreadable value so the system preference applies', () => {
    const storage = memoryStorage({ [THEME_STORAGE_KEY]: 'neon' });

    expect(migrateStoredTheme(storage)).toBeUndefined();
    expect(storage.values.has(THEME_STORAGE_KEY)).toBe(false);
  });

  it('does nothing when no choice was saved', () => {
    const storage = memoryStorage({});

    expect(migrateStoredTheme(storage)).toBeUndefined();
    expect(storage.values.size).toBe(0);
  });
});
