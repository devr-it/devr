import { useStore } from '@nanostores/react';
import { atom } from 'nanostores';
import { useEffect, useRef } from 'react';
import { useCanEdit } from '~/lib/hooks/useCanEdit';
import { chatId as currentProject } from '~/lib/persistence/history/useChatHistory';
import { projectRuntime as sandboxReady } from '~/lib/project-runtime';
import { streamingState as replyInProgress } from '~/lib/stores/conversation/streaming';
import { workbenchStore as workbench } from '~/lib/stores/workspace/workbench';
import { BACKEND_FILE, SDK_TYPES, sdkSource } from '~/lib/team/backend-config';
import { CONNECTIONS_FILE } from '~/lib/team/connections';
import { WORK_DIR as ROOT } from '~/utils/constants';
import { userMessage } from '~/utils/userMessage';

/*
 * Keeps the app's built-in backend in step with studio.backend.json:
 *   1. sends the file to Studio (validated, stored as the Dev backend),
 *   2. writes the client SDK into the project (src/lib/studio.js or studio.js),
 *      pointing the preview at the app's Dev API.
 */

type SyncState = {
  status: 'none' | 'syncing' | 'ok' | 'error';
  message?: string;
  devApi?: string | null;
};

export const backendSync = atom<SyncState>({ status: 'none' });

const CONFIG_PATH = `${ROOT}/${BACKEND_FILE}`;
const MANIFEST_PATH = `${ROOT}/${CONNECTIONS_FILE}`;

/** Edits settle for this long before anything is sent. */
const SETTLE_MS = 800;

/** The status the apps API uses for a file that failed validation. */
const INVALID = 422;

type ApiReply = { error?: string; devApi?: string | null };

async function postToApps(payload: Record<string, unknown>) {
  const response = await fetch('/api/apps', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const reply = (await response.json().catch(() => ({}))) as ApiReply;

  return { status: response.status, ok: response.ok, reply };
}

/** Puts a problem with a config file in front of the person, with a ready-made fix request for the AI. */
function reportInvalid(title: string, file: string, error: string | undefined) {
  workbench.actionAlert.set({
    type: 'error',
    title,
    source: 'terminal',
    description: error || `${file} is invalid`,
    content: `${error}\n\nFix ${file} so it matches the documented format.`,
  });
}

/** Writes `content` unless the file already holds exactly that, creating parent folders as needed. */
async function writeIfChanged(path: string, content: string) {
  const { fs } = await sandboxReady;
  const existing = await fs.readFile(path, 'utf-8').catch(() => null);

  if (existing === content) {
    return;
  }

  const slash = path.lastIndexOf('/');

  if (slash > 0) {
    await fs.mkdir(path.slice(0, slash), { recursive: true });
  }

  await fs.writeFile(path, content);
}

/** The text of a project file, or null when it is missing or binary. */
function useProjectText(path: string) {
  const all = useStore(workbench.files);
  const entry = all[path];

  return { all, text: entry?.type === 'file' && !entry.isBinary ? entry.content : null };
}

export function useBackendSync() {
  const { all, text } = useProjectText(CONFIG_PATH);
  const project = useStore(currentProject);
  const replying = useStore(replyInProgress);
  const canEdit = useCanEdit();
  const hasSrc = Object.keys(all).some((path) => path.startsWith(`${ROOT}/src/`));
  const sentKey = useRef<string | null>(null);

  useEffect(() => {
    // The server takes these only from people who can edit the project.
    if (!text || !canEdit) {
      backendSync.set({ status: 'none' });
      sentKey.current = null;

      return undefined;
    }

    const key = project ? [project, hasSrc, text].join('\n') : null;

    if (key === null || key === sentKey.current) {
      return undefined;
    }

    const send = async () => {
      sentKey.current = key;
      backendSync.set({ ...backendSync.get(), status: 'syncing' });

      try {
        const { ok, status, reply } = await postToApps({ op: 'backend-sync', project, config: text });

        if (!ok) {
          backendSync.set({ status: 'error', message: reply.error || 'Could not apply studio.backend.json.' });

          // Mid-reply the AI may still fix the file: check again afterwards, and only interrupt once it is done.
          if (replyInProgress.get()) {
            sentKey.current = null;
          } else if (status === INVALID) {
            reportInvalid('Backend configuration problem', 'studio.backend.json', reply.error);
          }

          return;
        }

        if (reply.devApi) {
          const stem = hasSrc ? 'src/lib/studio' : 'studio';
          await writeIfChanged(`${stem}.js`, sdkSource(reply.devApi, window.location.origin));
          await writeIfChanged(`${stem}.d.ts`, SDK_TYPES);
        }

        backendSync.set({ status: 'ok', devApi: reply.devApi });
      } catch (failure) {
        sentKey.current = null;
        backendSync.set({ status: 'error', message: userMessage(failure, 'Sync failed.') });
      }
    };

    const pending = setTimeout(send, SETTLE_MS);

    return () => clearTimeout(pending);
  }, [text, project, hasSrc, replying, canEdit]);
}

/*
 * Apps with their own server declare their connections in devr.json; it is
 * sent to Devr so the app host lets the app use exactly those tools.
 */
export function useManifestSync() {
  const { text } = useProjectText(MANIFEST_PATH);
  const canEdit = useCanEdit();
  const project = useStore(currentProject);
  const replying = useStore(replyInProgress);
  const sentKey = useRef<string | null>(null);

  useEffect(() => {
    const key = text && project && canEdit && !replying ? `${project}\n${text}` : null;

    if (key === null || key === sentKey.current) {
      return undefined;
    }

    const send = async () => {
      sentKey.current = key;

      const outcome = await postToApps({ op: 'manifest-sync', project, manifest: text }).catch(() => null);

      if (outcome?.status === INVALID) {
        reportInvalid('App manifest problem', CONNECTIONS_FILE, outcome.reply.error);
      } else if (!outcome?.ok) {
        sentKey.current = null; // try again on the next change
      }
    };

    const pending = setTimeout(send, SETTLE_MS);

    return () => clearTimeout(pending);
  }, [text, project, replying, canEdit]);
}
