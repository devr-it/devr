import { DevrRuntime } from './runtime';
import { canEditProjectId, sharedSandbox } from '~/lib/stores/collab';
import { previewReloads, sandboxControls, sandboxState } from '~/lib/stores/sandbox';

/** How often an open, visible project says it is in use; the runner pauses one after 20 idle minutes. */
const HEARTBEAT_MS = 60_000;

/**
 * Keeps the sandbox running while its tab is visible. A hidden tab lets it pause; coming back
 * to the tab resumes it.
 */
function watchVisibility(runtime: DevrRuntime) {
  const visible = () => document.visibilityState === 'visible';

  setInterval(() => visible() && void runtime.heartbeat(), HEARTBEAT_MS);

  document.addEventListener('visibilitychange', () => {
    if (!visible()) {
      return;
    }

    // Checked first: a tab that slept may not know yet that its sandbox was paused.
    void runtime
      .heartbeat()
      .then(() => {
        const kind = sandboxState.get()?.kind;

        return kind === 'paused' || kind === 'failed' ? runtime.resume() : undefined;
      })
      .catch(() => undefined);
  });
}

/** True when this server runs projects in Devr Sandboxes and someone is signed in. */
export async function sandboxesEnabled(): Promise<boolean> {
  try {
    const response = await fetch('/api/store', { credentials: 'same-origin' });
    const body = (await response.json()) as { sandboxes?: boolean; user?: unknown };

    return response.ok && body.sandboxes === true && Boolean(body.user);
  } catch {
    return false;
  }
}

/**
 * The runtime follows the open project. A project gets its id when its first message is saved;
 * calls wait until then. Opening a different project reloads the page, so the terminal, the
 * command shell and the previews all start fresh in that project's sandbox.
 */
export async function bootDevrRuntime(): Promise<DevrRuntime> {
  const { chatId } = await import('~/lib/persistence/history/useChatHistory');

  sharedSandbox.set(true);

  let bound: string | undefined;

  const project = new Promise<string>((resolve) => {
    const bind = (id: string | undefined) => {
      if (!id) {
        return;
      }

      if (bound === undefined) {
        bound = id;
        resolve(id);
      } else if (bound !== id) {
        window.location.reload();
      }
    };

    bind(chatId.get());
    chatId.subscribe(bind);
  });

  const runtime = new DevrRuntime(project, undefined, {
    mayStart: canEditProjectId,
    onState: (state) => sandboxState.set(state),
    onPreviewReload: () => previewReloads.set(previewReloads.get() + 1),
  });

  sandboxControls.set({
    resume: () => runtime.resume(),
    refreshPreviews: () => runtime.refreshPreviews({ all: true }),
  });
  watchVisibility(runtime);

  return runtime;
}
