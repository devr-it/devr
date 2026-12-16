import { webcontainer as runtime } from '~/lib/webcontainer';

let watching = false;

/**
 * Called once the page is interactive. Importing `~/lib/webcontainer` already
 * starts the single runtime boot; this only attaches a listener so a failed boot
 * is logged here rather than surfacing as an unhandled rejection.
 */
export function prebootWebContainer(): void {
  if (watching || typeof window === 'undefined') {
    return;
  }

  watching = true;
  runtime.catch((error: unknown) => console.error('[runtime] boot failed:', error));
}
