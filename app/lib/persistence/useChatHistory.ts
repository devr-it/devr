import type { UIMessage as Message } from 'ai';
import { atom as store } from 'nanostores';
import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import * as router from 'react-router';
import { toast as notify } from 'react-toastify';
import * as snapshots from './chat-snapshot';
import * as cache from './chatCache';
import * as saveQueues from './chatSaveQueue';
import * as storage from './db';
import type { ChatDatabase, IChatMetadata } from './db';
import { getMessageAnnotations, getMessageText, hasMessageFlag, type AnyMessage } from './messageMigration';
import { renameOldFiles } from './old-names';
import type { Snapshot } from './types';
import { projectRuntime as containerReady } from '~/lib/project-runtime';
import { markWorkspaceUsed as noteContainerInUse } from '~/lib/project-runtime/workspace-usage';
import {
  canEditProject,
  canEditProjectId,
  projectAccess,
  sharedSandbox,
  showAccessFor,
  type ProjectAccess,
} from '~/lib/stores/collab';
import type { FileMap } from '~/lib/stores/files';
import { workbenchStore as workbench } from '~/lib/stores/workbench';
import { chatToMarkdown, titleFromMessage } from '~/lib/team/documents';
import { readMemory } from '~/lib/team/project-memory';
import * as constants from '~/utils/constants';
import { downloadBlob as saveFile } from '~/utils/downloadBlob';
import { eventLogger as events } from '~/utils/logger';
import type { ProjectCommands as SetupCommands } from '~/utils/projectCommands';
import { userMessage } from '~/utils/userMessage';

/*
 * The chat on screen and its storage. This hook loads a saved chat when the
 * route names one, writes the conversation back as it grows, and keeps the
 * workbench (files and container) matched to whichever chat is showing.
 */

/** A saved chat as storage holds it. */
export type ChatHistoryItem = Record<'id' | 'timestamp', string> & {
  messages: Message[];
  urlId?: string;
  metadata?: IChatMetadata;

  /** Shown in the sidebar and the header. */
  description?: string;

  /** Team mode: who created the project. */
  ownerName?: string;
  ownerId?: string;

  /** Team mode: what the signed-in person may do with it. */
  access?: ProjectAccess;
};

/** One row of the sidebar's chat list; `useRecordId` links by record id instead of url id. */
export type ChatHistoryEntry = Pick<ChatHistoryItem, 'id' | 'timestamp' | 'ownerName' | 'ownerId' | 'access'> &
  Record<'urlId' | 'description', string> & { useRecordId?: boolean };

const FALLBACK_TITLE = 'Untitled chat';
const MAX_TITLE_CHARS = 100;

const NOTICES = {
  snapshotFailed: 'Failed to save chat snapshot.',
  noRecordId: 'Failed to save chat messages: Chat ID missing.',
  duplicated: 'Chat duplicated successfully',
  duplicateFailed: 'Failed to duplicate chat',
  imported: 'Chat imported successfully',
  importFailed: 'Failed to import chat',
  storageMissing: 'Chat persistence is unavailable',
};

/**
 * What to call a chat: its description if it has a non-blank one, else its
 * first visible user prompt with the model and provider markers removed.
 */
export function getChatHistoryTitle(chat: Pick<ChatHistoryItem, 'description' | 'messages'>) {
  if (chat.description?.trim()) {
    return chat.description;
  }

  const opening = chat.messages.find((entry) => entry.role === 'user' && !hasMessageFlag(entry, 'hidden'));

  if (opening === undefined) {
    return FALLBACK_TITLE;
  }

  const prompt = [constants.MODEL_REGEX, constants.PROVIDER_REGEX].reduce(
    (text, marker) => text.replace(marker, ''),
    getMessageText(opening),
  );

  const title = titleFromMessage(prompt).trim().replace(/\s+/g, ' ').slice(0, MAX_TITLE_CHARS);

  return title || FALLBACK_TITLE;
}

const storageWanted = !import.meta.env.VITE_DISABLE_PERSISTENCE;
const inBrowser = typeof window !== 'undefined';

/** Storage handle; undefined during SSR, with persistence disabled, or when it could not be opened. */
export const db = storageWanted && inBrowser ? await storage.openDatabase() : undefined;

/** Record id of the chat on screen. */
export const chatId = store<string | undefined>(undefined);

/** Title of the chat on screen. */
export const description = store<string | undefined>(undefined);

/** Repository origin of the chat on screen, for chats cloned from git. */
export const chatMetadata = store<IChatMetadata | undefined>(undefined);

// Per-project state (previews, terminals, ...) is keyed by this counter and starts afresh on a chat change.
chatId.listen((id) => {
  showAccessFor(id);
  workbench.projectGeneration.set(workbench.projectGeneration.get() + 1);
});

/*
 * All workbench resets and snapshot mounts are serialised through one queue,
 * so two quick chat switches can never interleave their file operations.
 */
let fileWorkTail: Promise<void> = Promise.resolve();

function queueFileWork(work: () => Promise<void>): Promise<void> {
  const turn = fileWorkTail.then(work, work);
  fileWorkTail = turn.then(
    () => undefined,
    () => undefined,
  );

  return turn;
}

/** A viewer of a project in a shared sandbox: they read the saved files and never write to it or start it. */
const onlyReads = (recordId: string) => sharedSandbox.get() && !canEditProjectId(recordId);

/** Puts a snapshot's files into the container and the file store with a single mount. */
function restoreSnapshotFiles(recordId: string, snapshot: Snapshot, stillWanted: () => boolean): Promise<void> {
  const { files, removed } = renameOldFiles(snapshot.files ?? {});
  const fileEntries = Object.entries(files);

  const nothingToRestore = !fileEntries.some(([, entry]) => Boolean(entry));

  return nothingToRestore
    ? Promise.resolve(undefined)
    : queueFileWork(async () => {
        const container = stillWanted() ? await containerReady : undefined;

        if (!container || !stillWanted()) {
          return;
        }

        const rebuilt = snapshots.buildSnapshotTree(fileEntries, container.workdir);

        // One mount for the whole tree is far quicker than writing files one at a time.
        if (!onlyReads(recordId)) {
          noteContainerInUse(container);
          await container.mount(rebuilt.tree);

          // A sandbox can still hold the files under their old names; left there, they would come back.
          for (const path of removed) {
            await container.fs.rm(path.replace(`${container.workdir}/`, ''), { force: true }).catch(() => undefined);
          }
        }

        if (stillWanted()) {
          workbench.files.set({ ...workbench.files.get(), ...rebuilt.restoredFiles });
        }
      });
}

async function writeSnapshot(
  database: ChatDatabase,
  recordId: string,
  chatIndex: string,
  files: FileMap,
  summary?: string,
) {
  const snapshot: Snapshot = { chatIndex, files, summary };

  try {
    await storage.setSnapshot(database, recordId, snapshot);
  } catch (failure) {
    console.error('Failed to save snapshot:', failure);
    notify.error(NOTICES.snapshotFailed);
    throw failure;
  }
}

function forgetCached(...keys: Array<string | undefined>) {
  for (const key of keys) {
    if (key) {
      cache.invalidateChatCache(key);
    }
  }
}

/** Replaces the current URL with /chat/<key>, keeping query and hash minus `by=record`. */
function moveToChatRoute(key: string, navigate: router.NavigateFunction) {
  const target = new URL(window.location.href);
  target.pathname = `/chat/${key}`;

  if (target.searchParams.get('by') === 'record') {
    target.searchParams.delete('by');
  }

  navigate(target.pathname + target.search + target.hash, { replace: true });
}

const slugForFile = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'project';

/** Everything the chat screen renders from. Always replaced whole, so two chats never mix. */
type ChatView = Record<'initialMessages' | 'archivedMessages', Message[]> & {
  restoredProject?: SetupCommands;

  /** This view replaces the previous transcript and workbench instead of continuing them. */
  chatChanged: boolean;
};

const blankView = (chatChanged: boolean): ChatView => ({
  initialMessages: [],
  archivedMessages: [],
  restoredProject: undefined,
  chatChanged,
});

/** Mutable bookkeeping that must not cause renders. */
interface Tracker {
  /** Incremented to cancel the load in flight. */
  loadTicket: number;

  /** Incremented to drop saves queued for a chat that was left. */
  saveTicket: number;

  /** Route key the queued saves belong to. */
  routeKey: string | undefined;
  alive: boolean;

  /*
   * Record whose messages and files are showing. Tracked by record rather than
   * route: a new chat moves from / to /chat/<id> once saved, and that move is
   * not a switch.
   */
  onScreenId?: string;
  onScreenRewind: string | null;

  /** A reset began but did not finish (for example, a switch that was overtaken). */
  workbenchStale: boolean;

  /** New chat whose route is catching up with it; its live state is kept. */
  arrivingId?: string;

  /** Record creation for a new chat, shared by every save that races it. */
  creating?: Promise<{ id: string; urlId?: string }>;

  /** Created chat that navigates once its first reply has finished. */
  awaitingRoute?: { id: string; urlId?: string };

  /** urlId of the record on screen. */
  urlId?: string;
}

function clearOpenChat(tracker: Tracker) {
  tracker.urlId = undefined;
  [description, chatId, chatMetadata].forEach((field) => field.set(undefined));
}

interface LoadContext {
  tracker: Tracker;
  ticket: number;
  rewindTarget: string | null;
  byRecordId: boolean;
  navigate: router.NavigateFunction;
  setView: Dispatch<SetStateAction<ChatView>>;
  setReady: (ready: boolean) => void;
}

const isLive = ({ tracker, ticket }: LoadContext) => tracker.loadTicket === ticket;

/** Empties the workbench for a chat switch (under the file-work queue). */
function emptyWorkbench(context: LoadContext, forget: boolean) {
  const { tracker } = context;
  const live = () => isLive(context);

  return queueFileWork(async () => {
    if (!live()) {
      return;
    }

    tracker.workbenchStale = true;

    if (forget) {
      tracker.onScreenId = undefined;
    }

    await workbench.resetWorkbench(live);
  });
}

/** Puts a loaded record on screen: resets and restores the workbench when the project changes. */
async function presentChat(context: LoadContext, database: ChatDatabase, record: ChatHistoryItem, saved?: Snapshot) {
  const { tracker, rewindTarget, setView, setReady } = context;
  const live = () => isLive(context);
  const { messages } = record;
  const rewindId = rewindTarget !== null && messages.some(({ id }) => id === rewindTarget) ? rewindTarget : null;

  const stayingOnNewChat =
    rewindId === null &&
    !tracker.workbenchStale &&
    tracker.arrivingId === record.id &&
    tracker.onScreenId === record.id;

  if (stayingOnNewChat) {
    // Just saved from "/" and already showing with its live state: only the route changed.
    tracker.arrivingId = undefined;
    setView((current) => ({ ...current, chatChanged: false }));
    setReady(true);

    return;
  }

  const switching = tracker.workbenchStale || tracker.onScreenId !== record.id || tracker.onScreenRewind !== rewindId;

  let snapshot: Snapshot = saved ?? { chatIndex: '', files: {} };
  let range = snapshots.getSnapshotHistoryRange(messages, snapshot, rewindId);

  // A rewind to before the latest snapshot uses the checkpoint archived for that point.
  if (rewindId !== null && range.end - range.start > 1) {
    const between = messages.slice(range.start + 1, range.end);
    const archived = await storage.getArchivedSnapshot(database, record.id, between);

    if (!live()) {
      return;
    }

    if (archived) {
      snapshot = archived;
      range = snapshots.getSnapshotHistoryRange(messages, snapshot, rewindId);
    }
  }

  const bringBackFiles = switching && range.start >= 0;

  if (switching) {
    await emptyWorkbench(context, true);

    if (!live()) {
      return;
    }

    if (bringBackFiles) {
      /*
       * The sandbox runtime boots for the chat in chatId and holds every file
       * call until it is set, so name the chat before writing its files back.
       * (The old project was emptied above, under the previous id.)
       */
      chatId.set(record.id);
      await restoreSnapshotFiles(record.id, snapshot, live);

      if (!live()) {
        return;
      }
    }
  }

  const { visible, archived } = snapshots.prepareSnapshotMessages(messages, snapshot, range);
  const restart = bringBackFiles && !onlyReads(record.id);
  const restoredProject = restart ? await snapshots.getRestoredProjectCommands(snapshot, visible) : undefined;

  if (!live()) {
    return;
  }

  Object.assign(tracker, {
    onScreenId: record.id,
    onScreenRewind: rewindId,
    workbenchStale: false,
    urlId: record.urlId,
  });
  setView({ initialMessages: visible, archivedMessages: archived, restoredProject, chatChanged: switching });
  description.set(getChatHistoryTitle(record));
  chatId.set(record.id);
  chatMetadata.set(record.metadata);
  setReady(true);
}

/** After a failed load: say so, empty the workbench, and leave a blank chat. */
async function recoverFromLoadFailure(context: LoadContext, failure: unknown) {
  const { tracker, setView, setReady } = context;
  const live = () => isLive(context);

  console.error(failure);
  events.error('Failed to load chat messages or snapshot', failure);
  notify.error(`Failed to load chat: ${userMessage(failure, 'Open it again.')}`);

  try {
    await emptyWorkbench(context, false);

    if (live()) {
      tracker.workbenchStale = false;
    }
  } catch (resetFailure) {
    events.error('Failed to reset the workbench after a chat load error', resetFailure);
  }

  if (!live()) {
    return;
  }

  tracker.onScreenId = undefined;
  tracker.arrivingId = undefined;
  setView(blankView(true));
  clearOpenChat(tracker);
  setReady(true);
}

async function loadSavedChat(context: LoadContext, database: ChatDatabase, key: string) {
  const { tracker, byRecordId, navigate, setReady } = context;

  if (!tracker.arrivingId) {
    setReady(false);
  }

  try {
    const readChat = byRecordId ? storage.getMessagesById : cache.getCachedMessages;
    const record = await readChat(database, key);
    const saved = record ? await cache.getCachedSnapshot(database, record.id) : undefined;

    if (!isLive(context)) {
      return;
    }

    if (record?.messages.length) {
      await presentChat(context, database, record, saved);
      return;
    }

    // nothing saved under this address: start a fresh chat on the home route
    const startOver = () => navigate('/', { replace: true });
    startOver();
    setReady(true);
  } catch (failure) {
    if (isLive(context)) {
      await recoverFromLoadFailure(context, failure);
    }
  }
}

function showNewChat(context: LoadContext) {
  const { tracker, setView, setReady } = context;
  const live = () => isLive(context);

  /*
   * A new chat is saved before its first reply finishes, while the route is
   * still "/". A query change on "/" during that time is the same chat, so its
   * reply and files must stay.
   */
  if (tracker.onScreenId && tracker.awaitingRoute?.id === tracker.onScreenId) {
    setView((current) => ({ ...current, chatChanged: false }));
    setReady(true);

    return;
  }

  const leaving = tracker.onScreenId !== undefined || tracker.workbenchStale;

  if (leaving) {
    tracker.workbenchStale = true;
    tracker.onScreenId = undefined;
  }

  setReady(false);

  queueFileWork(async () => {
    if (leaving && live()) {
      await workbench.resetWorkbench(live);
    }
  }).then(
    () => {
      if (live()) {
        tracker.workbenchStale = false;
        setReady(true);
      }
    },
    (failure) => {
      events.error('Failed to empty the workbench', failure);

      if (live()) {
        setReady(true);
      }
    },
  );

  setView(blankView(leaving));
  clearOpenChat(tracker);
}

export function useChatHistory(options?: { loadHistory?: boolean }) {
  const loadHistory = options?.loadHistory ?? true;
  const navigate = router.useNavigate();
  const routeId = router.useParams<{ id?: string }>().id;
  const [query] = router.useSearchParams();
  const byRecordId = query.get('by') === 'record';
  const rewindTarget = query.get('rewindTo');

  const routeKey =
    routeId === undefined || routeId === '' ? undefined : JSON.stringify([routeId, byRecordId, rewindTarget]);

  const [view, setView] = useState<ChatView>(() => blankView(false));
  const [ready, setReady] = useState<boolean>(() => false);
  const [saveQueue] = useState(saveQueues.createChatSaveQueue);

  const trackerRef = useRef<Tracker | null>(null);
  trackerRef.current ??= {
    loadTicket: 0,
    saveTicket: 0,
    routeKey,
    alive: false,
    onScreenRewind: null,
    workbenchStale: false,
  };

  const tracker = trackerRef.current;

  const abandonSaves = () => {
    tracker.saveTicket += 1;
    saveQueue.discardCheckpoint();
  };

  // A save started for one route must never land once the person has moved on.
  const liveWhileMounted = () => {
    tracker.alive = true;

    return () => {
      tracker.alive = false;
      abandonSaves();
    };
  };
  const followRoute = () => {
    if (tracker.routeKey !== routeKey) {
      tracker.routeKey = routeKey;
      abandonSaves();
    }
  };

  useLayoutEffect(liveWhileMounted, [saveQueue]);
  useLayoutEffect(followRoute, [routeKey, saveQueue]);

  useEffect(() => {
    // Secondary users of the hook (sidebar export/duplicate) never own the chat or the workbench.
    if (!loadHistory) {
      setReady(true);
      return undefined;
    }

    tracker.loadTicket += 1;

    const context: LoadContext = {
      tracker,
      ticket: tracker.loadTicket,
      rewindTarget,
      byRecordId,
      navigate,
      setView,
      setReady,
    };

    const stop = () => {
      if (isLive(context)) {
        tracker.loadTicket += 1;
      }
    };

    if (!db) {
      setReady(true);

      if (storageWanted) {
        events.error('Chat persistence initialization failed', new Error(NOTICES.storageMissing));
        notify.error(NOTICES.storageMissing);
      }
    } else if (routeId) {
      void loadSavedChat(context, db, routeId);
    } else {
      showNewChat(context);
    }

    return stop;

    // `query` is listed deliberately: any query change re-runs this, keeping the chat but refreshing what derives from it.
  }, [loadHistory, routeId, byRecordId, rewindTarget, navigate, query]);

  /**
   * Persists the transcript. Streaming saves are merged into periodic
   * checkpoints; a final save also stores the file snapshot and moves a brand
   * new chat onto its /chat/<id> route.
   */
  const storeMessageHistory = (messages: Message[], isStreaming = false): Promise<void> => {
    const belongsHere = tracker.alive && tracker.routeKey === routeKey;

    // A viewer's copy is never saved; the server would refuse it.
    if (!belongsHere || !canEditProject(projectAccess.get())) {
      return Promise.resolve(undefined);
    }

    const ticket = tracker.saveTicket;
    const outdated = () => ticket !== tracker.saveTicket;
    const { initialMessages: loadedMessages, archivedMessages: olderMessages } = view;

    const runSave = async () => {
      if (!db || outdated()) {
        return;
      }

      const lead = workbench.firstArtifact;
      const storable = messages.filter((entry) => !hasMessageFlag(entry, 'no-store'));
      const newest = storable[storable.length - 1];

      if (newest === undefined) {
        return;
      }

      const summary =
        newest.role === 'assistant'
          ? (getMessageAnnotations(newest).find(({ type }) => type === 'chatSummary')?.summary as string | undefined)
          : undefined;

      const hasTitle = Boolean(description.get()?.trim());

      if (!hasTitle) {
        description.set(getChatHistoryTitle({ description: lead?.title, messages: storable }));
      }

      const transcript = olderMessages.concat(storable);

      let urlId = tracker.urlId;
      let created: Tracker['awaitingRoute'];
      let ownsCreation = false;

      if (!loadedMessages.length && !chatId.get()) {
        // The first save of a new chat creates its record, exactly once even when saves race.
        let creation = tracker.creating;

        if (creation === undefined) {
          ownsCreation = true;
          creation = storage.createChatWithNextId(
            db,
            transcript,
            lead?.id,
            description.get(),
            chatMetadata.get(),
            Boolean(lead?.id),
          );
          tracker.creating = creation;
        }

        try {
          created = await creation;
        } finally {
          if (ownsCreation && tracker.creating === creation) {
            tracker.creating = undefined;
          }
        }

        if (outdated()) {
          return;
        }

        urlId = created.urlId;

        if (ownsCreation) {
          // Take ownership before announcing the id, so the route handoff recognises this chat.
          Object.assign(tracker, { onScreenId: created.id, urlId, awaitingRoute: created });
          chatId.set(created.id);
        }
      }

      const recordId = created ? created.id : chatId.get();

      if (!recordId) {
        events.error('Chat save skipped: no record id is set');
        notify.error(NOTICES.noRecordId);

        return;
      }

      // A record created just now already holds this transcript.
      if (!ownsCreation) {
        await storage.setMessages(db, recordId, transcript, urlId, description.get(), undefined, chatMetadata.get());
      }

      // The write landed whether or not the person moved on, so the cached copy is stale regardless.
      forgetCached(recordId, urlId);

      if (isStreaming || outdated()) {
        return;
      }

      // Pending file actions go first, or the snapshot could capture an older (or empty) file tree.
      await workbench.waitForExecutionQueue();

      if (outdated()) {
        return;
      }

      await writeSnapshot(db, recordId, newest.id, workbench.files.get(), summary);
      forgetCached(recordId, urlId);

      const destination = tracker.awaitingRoute;

      if (destination && destination.id === recordId) {
        tracker.awaitingRoute = undefined;
        tracker.arrivingId = destination.id;
        moveToChatRoute(destination.urlId || destination.id, navigate);
      }
    };

    return saveQueue.submit(runSave, isStreaming);
  };

  const duplicateCurrentChat = async (listItemId: string) => {
    const database = db;

    if (!database || !listItemId) {
      return;
    }

    try {
      const copyId = await storage.duplicateChat(database, listItemId);
      navigate(`/chat/${copyId}`);
      notify.success(NOTICES.duplicated);
    } catch (failure) {
      console.error(failure);
      notify.error(NOTICES.duplicateFailed);
    }
  };

  const importChat = async (title: string, messages: Message[], metadata?: IChatMetadata) => {
    if (!db) {
      return;
    }

    try {
      navigate(`/chat/${await storage.createChatFromMessages(db, title, messages, metadata)}`);
      notify.success(NOTICES.imported);
    } catch (failure) {
      notify.error(failure instanceof Error ? `${NOTICES.importFailed}: ${failure.message}` : NOTICES.importFailed);
    }
  };

  /** The stored record (unmigrated) for an export: by record id when known, else by the route key. */
  const findExportRecord = async (database: ChatDatabase, id?: string) => {
    const recordId = id ?? tracker.onScreenId ?? (byRecordId ? routeId : undefined);

    if (recordId) {
      return storage.getMessagesByIdRaw(database, recordId);
    }

    if (!routeId) {
      return undefined;
    }

    return (await storage.getMessagesByUrlIdRaw(database, routeId)) || storage.getMessagesByIdRaw(database, routeId);
  };

  /**
   * Downloads a chat: `json` is an exact backup that Import accepts again;
   * `markdown` is a readable copy that also carries the project memory.
   */
  const exportChat = async (id?: string, format: 'json' | 'markdown' = 'json') => {
    // Raw reads, so a backup reproduces the stored record rather than a migrated view of it.
    const chat = db ? await findExportRecord(db, id) : undefined;

    if (!chat) {
      return;
    }

    if (format === 'markdown') {
      const title = chat.description || 'Devr project';
      const shown = (chat.messages as AnyMessage[]).filter((entry) => !hasMessageFlag(entry, 'hidden'));

      const markdown = chatToMarkdown({
        title,
        messages: shown as never,
        memory: readMemory(workbench.files.get() as never),
      });

      saveFile(new Blob([markdown], { type: 'text/markdown' }), `${slugForFile(title)}.md`);

      return;
    }

    const exportDate = new Date().toISOString();
    const backup = JSON.stringify({ messages: chat.messages, description: chat.description, exportDate }, null, 2);

    saveFile(new Blob([backup], { type: 'application/json' }), `chat-${exportDate}.json`);
  };

  return {
    ready,
    openingSavedChat: Boolean(routeId) && !ready,
    initialMessages: view.initialMessages,
    archivedMessages: view.archivedMessages,
    restoredProject: view.restoredProject,
    chatChanged: view.chatChanged,
    storeMessageHistory,
    duplicateCurrentChat,
    importChat,
    exportChat,
  };
}
