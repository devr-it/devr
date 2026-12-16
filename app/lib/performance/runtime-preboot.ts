import { projectRuntime as runtime } from '~/lib/project-runtime';

let watching = false;

/**
 * Called once the page is interactive. Importing `~/lib/projectRuntime` already
 * starts the single runtime boot; this only attaches a listener so a failed boot
 * is logged here rather than surfacing as an unhandled rejection.
 */
export function prebootRuntime(): void {
  if (watching || typeof window === 'undefined') {
    return;
  }

  watching = true;
  runtime.catch((error: unknown) => console.error('[runtime] boot failed:', error));
}
