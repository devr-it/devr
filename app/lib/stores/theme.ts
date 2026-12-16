import { atom } from 'nanostores';
import { migrateStoredTheme, normalizeTheme, THEME_STORAGE_KEY, type Theme } from '~/types/theme';
import { eventLogger } from '~/utils/logger';

export type { Theme } from '~/types/theme';

export const kTheme = THEME_STORAGE_KEY;
export const DEFAULT_THEME: Theme = 'light';

/*
 * Starting value: the saved choice if storage works, else whatever the server
 * rendered on <html data-theme>, else light. The server always starts light.
 */
function startingTheme(): Theme {
  if (import.meta.env.SSR) {
    return DEFAULT_THEME;
  }

  let saved: Theme | undefined | null;

  try {
    saved = migrateStoredTheme(localStorage);
  } catch {
    saved = null; // private browsing can block storage
  }

  return saved || normalizeTheme(document.documentElement.getAttribute('data-theme')) || DEFAULT_THEME;
}

export const themeStore = atom<Theme>(startingTheme());

export const themeIsDark = () => themeStore.get() === 'dark';

export function setTheme(next: Theme) {
  themeStore.set(next);

  try {
    localStorage.setItem(kTheme, next);
  } catch {
    // Not saved; the choice holds until the page reloads.
  }

  document.documentElement.setAttribute('data-theme', next);
  eventLogger.info(`Theme changed to ${next}`);
}

export const toggleTheme = () => setTheme(themeIsDark() ? 'light' : 'dark');
