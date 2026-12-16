import { atom } from 'nanostores';
import type { SandboxState } from '~/lib/devr-runtime/runtime';

/*
 * The open project's Devr Sandbox as the preview needs it: is it running, starting, paused or
 * waiting for a slot. Filled by app/lib/devr-runtime/boot.ts; stays null where the project runs
 * in the browser.
 */
export const sandboxState = atom<SandboxState | null>(null);

/** Goes up each time the page in the preview frame has to be loaded again. */
export const previewReloads = atom(0);

export interface SandboxControls {
  /** Starts a paused sandbox, or tries a failed start again. */
  resume(): Promise<void>;

  /** Gets a fresh preview link for every running app, then reloads the preview. */
  refreshPreviews(): Promise<void>;
}

/** Set once a sandbox runtime is up. */
export const sandboxControls = atom<SandboxControls | null>(null);
