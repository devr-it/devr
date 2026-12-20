/*
 * Devr has exactly two looks: Light and Dark. Older versions offered
 * colour presets ("dark-nord", "light-solarized", …); those saved values are
 * folded into the matching mode by `normalizeTheme`.
 */
export const THEMES = [
  { id: 'light', name: 'Light' },
  { id: 'dark', name: 'Dark' },
] as const;

export type Theme = (typeof THEMES)[number]['id'];
export type ThemeMode = Theme;

export function isTheme(value: unknown): value is Theme {
  return value === 'light' || value === 'dark';
}

/** Maps any stored theme value (including retired presets) to light or dark; unknown values give undefined. */
export function normalizeTheme(value: string | null | undefined): Theme | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim().toLowerCase();

  if (trimmed === 'dark' || trimmed.startsWith('dark-')) {
    return 'dark';
  }

  if (trimmed === 'light' || trimmed.startsWith('light-')) {
    return 'light';
  }

  return undefined;
}

export function getThemeMode(theme: Theme | string): ThemeMode {
  return normalizeTheme(theme) ?? 'light';
}

/** Where the choice is saved in the browser (kept from earlier versions so nobody loses it). */
export const THEME_STORAGE_KEY = 'devr_theme';

/** Keys from the retired preset and interface pickers; removed once the stored value is migrated. */
export const LEGACY_THEME_KEYS = ['devr_theme_light', 'devr_theme_dark', 'devr_interface_options'];

/**
 * Reads the saved theme and rewrites anything that is not plain "light" or
 * "dark" (old colour presets) so the next page load starts clean.
 */
export function migrateStoredTheme(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>): Theme | undefined {
  const stored = storage.getItem(THEME_STORAGE_KEY);
  const theme = normalizeTheme(stored);

  if (stored !== null && theme && stored !== theme) {
    storage.setItem(THEME_STORAGE_KEY, theme);
  }

  if (stored !== null && !theme) {
    storage.removeItem(THEME_STORAGE_KEY);
  }

  for (const key of LEGACY_THEME_KEYS) {
    storage.removeItem(key);
  }

  return theme;
}
