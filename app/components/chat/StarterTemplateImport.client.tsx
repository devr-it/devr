import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { starterErrorMessage, starterSnapshotFiles } from './starter-import';
import { primaryButton, quietButton } from '~/components/settings/ui';
import { LoadingOverlay } from '~/components/ui/LoadingOverlay';
import { createMessage } from '~/lib/common/messages/conversation';
import { createChatFromMessages, db, getMessagesByUrlIdRaw, setSnapshot } from '~/lib/persistence';
import { STARTER_TEMPLATES, WORK_DIR } from '~/utils/constants';
import { getTemplates } from '~/utils/selectStarterTemplate';

/** How long fetching a template may take before the page gives up and offers a retry. */
const GIVE_UP_AFTER_MS = 60_000;

// Same words as the route's server fallback, so nothing flickers when this mounts.
const LOADING_TEXT = 'Loading starter template...';

type Database = NonNullable<typeof db>;
type SavedThread = Parameters<typeof createChatFromMessages>[2];
type Fetched = NonNullable<Awaited<ReturnType<typeof getTemplates>>>;

/** The opening exchange of a starter chat: the ask, the files, then the setup steps if any. */
function openingMessages(label: string, fetched: Fetched) {
  const filesMessage = createMessage({ role: 'assistant', text: fetched.assistantMessage });
  const thread = [createMessage({ role: 'user', text: `Start a blank ${label} app.` }), filesMessage];

  if (fetched.setupMessage) {
    thread.push(createMessage({ role: 'assistant', text: fetched.setupMessage }));
  }

  return { thread: thread as SavedThread, filesMessageId: filesMessage.id! };
}

/** Writes the chat, then pins the template's files as its snapshot so a runtime reset keeps them. */
async function saveStarterChat(store: Database, title: string, label: string, fetched: Fetched) {
  const { thread, filesMessageId } = openingMessages(label, fetched);
  const urlId = await createChatFromMessages(store, title, thread);
  const stored = await getMessagesByUrlIdRaw(store, urlId);

  if (!stored) {
    throw new Error('The starter was saved but did not open. Try again.');
  }

  await setSnapshot(store, stored.id, {
    chatIndex: filesMessageId,
    files: starterSnapshotFiles(fetched.files, WORK_DIR),

    // Restoring the snapshot must not drop the starter's own messages.
    preserveMessagesOnRestore: true,
  });

  return urlId;
}

/**
 * Saves a new chat for one starter template and returns its url id. The
 * chat already holds the template's files and setup steps, so opening it
 * builds the project without the model.
 */
async function createStarterChat(templateName: string | null, signal: AbortSignal): Promise<string> {
  const template = STARTER_TEMPLATES.find((entry) => entry.name === templateName);

  if (!template) {
    throw new Error('Pick a starter from the home page first.');
  }

  const store = db;

  if (!store) {
    throw new Error('Projects cannot be saved in this browser right now, so the starter cannot be opened.');
  }

  const title = `${template.label} starter`;
  const fetched = await getTemplates(template.name, title, signal);

  // The page's deadline passed while the template was downloading; the card reports a timeout.
  signal.throwIfAborted();

  if (!fetched) {
    throw new Error('That starter is not available at the moment.');
  }

  return saveStarterChat(store, title, template.label, fetched);
}

function StarterFailed({ reason, onRetry }: { reason: string; onRetry: () => void }) {
  return (
    <section className="relative m-auto flex max-w-lg flex-col gap-3 rounded-[20px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 p-6 text-devr-elements-textPrimary">
      <h1 className="text-lg font-semibold">This starter did not open</h1>
      <p role="alert" className="text-[13px] leading-relaxed text-devr-elements-textSecondary">
        {reason}
      </p>
      <div className="mt-1 flex items-center gap-3">
        <button type="button" className={primaryButton} onClick={onRetry}>
          Try again
        </button>
        <a href="/" className={quietButton}>
          Back to homepage
        </a>
      </div>
    </section>
  );
}

/** Runs one attempt per `attempt` value; resolves to the failure text, if any. */
function useStarterChat(templateName: string | null, attempt: number) {
  const openChat = useNavigate();
  const [failure, setFailure] = useState<string>();

  useEffect(() => {
    const deadline = new AbortController();
    const timer = window.setTimeout(() => deadline.abort(), GIVE_UP_AFTER_MS);

    let live = true;

    setFailure(undefined);

    createStarterChat(templateName, deadline.signal)
      .then((urlId) => live && openChat(`/chat/${urlId}`, { replace: true }))
      .catch((cause: unknown) => live && setFailure(starterErrorMessage(cause, deadline.signal.aborted)))
      .finally(() => window.clearTimeout(timer));

    return () => {
      live = false;
      window.clearTimeout(timer);
      deadline.abort();
    };
  }, [templateName, attempt, openChat]);

  return failure;
}

/** The /starter?template=… route: builds the starter chat, then opens it. */
export function StarterTemplateImport() {
  const [query] = useSearchParams();
  const [round, setRound] = useState(0);
  const failure = useStarterChat(query.get('template'), round);

  return failure ? (
    <StarterFailed reason={failure} onRetry={() => setRound((n) => n + 1)} />
  ) : (
    <LoadingOverlay message={LOADING_TEXT} />
  );
}
