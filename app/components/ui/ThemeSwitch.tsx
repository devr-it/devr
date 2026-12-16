import { useStore } from '@nanostores/react';
import { memo, useSyncExternalStore } from 'react';
import { IconButton } from './IconButton';
import { themeStore, toggleTheme } from '~/lib/stores/theme';
import { getThemeMode } from '~/types/theme';

const noSubscribe = () => () => undefined;

/** True once running in the browser; false during SSR and the hydration pass. */
function useHydrated() {
  return useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
}

/** Sun/moon button that flips between light and dark. Renders nothing on the server. */
export const ThemeSwitch = memo((props: { className?: string }) => {
  const mode = getThemeMode(useStore(themeStore));

  if (!useHydrated()) {
    return null;
  }

  return (
    <IconButton
      className={props.className}
      size="xl"
      title="Toggle Theme"
      icon={mode === 'dark' ? 'i-ph-sun-dim-duotone' : 'i-ph-moon-stars-duotone'}
      onClick={toggleTheme}
    />
  );
});
