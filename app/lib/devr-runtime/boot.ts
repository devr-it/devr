import { DevrRuntime } from './runtime';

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
  const { chatId } = await import('~/lib/persistence/useChatHistory');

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

  return new DevrRuntime(project);
}
