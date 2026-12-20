import { useStore } from '@nanostores/react';
import { teamDefaultsStore, type TeamDefaults } from '~/lib/stores/integrations/providers';

const serverValue = (): TeamDefaults | null => null;

/**
 * Team defaults (AI providers with a server key, default model) for rendering.
 *
 * The store is filled by a request the browser starts as soon as the code
 * loads, so it can already hold a value while React is still hydrating the
 * server HTML, which was rendered without it. A plain `useStore` hands React
 * that browser value during hydration, the chat box renders a different
 * placeholder and buttons than the server did, and React throws error #418
 * and renders the whole document again. Reading null until hydration is done
 * keeps the first render equal to the server's; React re-renders with the
 * real value right after.
 */
export function useTeamDefaults(): TeamDefaults | null {
  return useStore(teamDefaultsStore, { ssr: serverValue });
}
