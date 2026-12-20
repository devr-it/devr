import { atom } from 'nanostores';
import { browserPreference, persistPreference } from './preferences';
import { THEME_STORAGE_KEY, normalizeTheme, migrateStoredTheme, type Theme } from '~/types/theme';
import { eventLogger } from '~/utils/logger';

export type { Theme } from '~/types/theme';
export const DEFAULT_THEME: Theme = 'light';
export const kTheme = THEME_STORAGE_KEY;

const rendered = typeof document === 'undefined' ? undefined : normalizeTheme(document.documentElement.dataset.theme);

const initial = import.meta.env.SSR
  ? DEFAULT_THEME
  : (browserPreference(migrateStoredTheme, undefined) ?? rendered ?? DEFAULT_THEME);

export const themeStore = atom<Theme>(initial);
export function themeIsDark() {
  return themeStore.get() === 'dark';
}
export function setTheme(theme: Theme) {
  themeStore.set(theme);

  if (typeof document === 'undefined') {
    return;
  }

  document.documentElement.dataset.theme = theme;
  persistPreference(kTheme, theme);
  eventLogger.info(`Theme changed to ${theme}`);
}
export function toggleTheme() {
  setTheme(themeIsDark() ? 'light' : 'dark');
}
