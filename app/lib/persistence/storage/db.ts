import type { UIMessage as Message } from 'ai';
import { latestCheckpoint } from './archive';
import * as browserStore from './db-indexeddb';
import type { Snapshot, SnapshotRecord } from './types';
import type { ChatHistoryItem as SavedChat } from './types';
import { baseRevision, rememberAccess, rememberRevision, saveConflict } from '~/lib/stores/collab';

/*
 * Where projects are stored, behind one set of functions.
 *
 * With team storage switched on (the server has DATABASE_URL), every call is
 * an operation posted to /api/store and projects live in the team's Postgres,
 * shared by all signed-in members. Otherwise they stay in this browser's
 * IndexedDB (db-indexeddb.ts). Callers hold whatever openDatabase() gave them
 * and pass it back in; that handle decides which backend serves the call.
 */

export type { IChatMetadata } from './db-indexeddb';

type IChatMetadata = browserStore.IChatMetadata;
export { migrateChatMessages } from './db-indexeddb';

type SaveArgs = browserStore.ChatSaveArgs;
type CreateArgs = browserStore.ChatCreateArgs;

export interface TeamUserInfo {
  id: string;
  name: string;
  email: string;
  role: 'owner' | 'admin' | 'member';
}

export interface ServerChatDatabase {
  readonly kind: 'team-server';
  readonly user: TeamUserInfo | null;

  /** Does nothing; lets code written for IndexedDB handles close this one too. */
  close(): void;
}

export type ChatDatabase = IDBDatabase | ServerChatDatabase;

const TEAM_KIND = 'team-server';
const STORE_ENDPOINT = '/api/store';

const EMPTY_TITLE = 'Description cannot be empty';
const NO_MESSAGE = 'Message not found';

const teamHandle = (user: TeamUserInfo | null): ServerChatDatabase => ({
  kind: TEAM_KIND,
  user,
  close: () => undefined,
});

export function isServerDatabase(db: ChatDatabase | null | undefined): db is ServerChatDatabase {
  return Boolean(db) && (db as Partial<ServerChatDatabase>).kind === TEAM_KIND;
}

/** A failed /api/store call, with the HTTP status and whatever JSON the server sent. */
export class StoreRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const inBrowser = () => typeof window !== 'undefined';

function sendToSignIn() {
  const here = `${window.location.pathname}${window.location.search}`;
  window.location.assign(`/login?next=${encodeURIComponent(here)}`);
}

/** Runs one team-store operation and returns its `result`. A 401 sends the browser to sign in. */
export async function callStore<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  const jsonHeaders = new Headers({ 'Content-Type': 'application/json' });
  const body = JSON.stringify({ op, args });

  const response = await fetch(STORE_ENDPOINT, {
    method: 'POST',
    credentials: 'same-origin',
    headers: jsonHeaders,
    body,
  });

  const signedOut = response.status === 401;

  // The session ended or access was taken away.
  if (signedOut && inBrowser()) {
    sendToSignIn();
  }

  type Reply = Record<string, unknown> & { result?: T; error?: string };

  const reply = (await response.json().catch(() => ({}))) as Reply;

  if (response.ok) {
    return reply.result as T;
  }

  const message = reply.error || `Project storage request failed (${response.status})`;
  throw new StoreRequestError(message, response.status, reply);
}

let teamProbe: Promise<ServerChatDatabase | null> | undefined;

async function probeTeamMode(): Promise<ServerChatDatabase | null> {
  try {
    const response = await fetch(STORE_ENDPOINT, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });

    // Team mode with nobody signed in. Never fall back to the browser store in that case.
    const signedOut = response.status === 401;

    if (signedOut || !response.ok) {
      return signedOut ? teamHandle(null) : null;
    }

    const info = (await response.json()) as { teamMode?: boolean; user?: TeamUserInfo | null };

    return info.teamMode ? teamHandle(info.user ?? null) : null;
  } catch {
    return null;
  }
}

/** Asks the server (once per page) whether team storage is on and who is signed in; null when it is off. */
export function getTeamDatabase(): Promise<ServerChatDatabase | null> {
  if (!inBrowser()) {
    return Promise.resolve(null);
  }

  return (teamProbe ??= probeTeamMode());
}

/** The storage handle for this page: the team store when enabled, else IndexedDB. Never rejects. */
export async function openDatabase(): Promise<ChatDatabase | undefined> {
  return (await getTeamDatabase()) ?? browserStore.openDatabase();
}

export async function hasChats(db: ChatDatabase): Promise<boolean> {
  if (isServerDatabase(db)) {
    return callStore<boolean>('hasChats');
  }

  return browserStore.hasChats(db);
}

/** Every saved chat. `{ lite: true }` (team store only) loads just the first messages, enough for the sidebar. */
export async function getAllChatRecords(db: ChatDatabase, options: { lite?: boolean } = {}): Promise<SavedChat[]> {
  if (isServerDatabase(db)) {
    return callStore<SavedChat[]>('listChats', { lite: options.lite === true });
  }

  return browserStore.getAllChatRecords(db);
}

const assertTimestamp = (timestamp: string | undefined) => {
  if (timestamp !== undefined && timestamp !== '' && Number.isNaN(Date.parse(timestamp))) {
    throw new Error('Invalid timestamp');
  }
};

/** Writes a chat. On the team store a stale save raises a conflict prompt instead of overwriting a teammate. */
export async function setMessages(db: ChatDatabase, ...args: SaveArgs): Promise<void> {
  if (!isServerDatabase(db)) {
    await browserStore.setMessages(db, ...args);
    return;
  }

  const [id, messages, urlId, description, timestamp, metadata] = args;

  assertTimestamp(timestamp);

  const upload = async (force: boolean) => {
    const saved = await callStore<{ revision?: number } | null>('setMessages', {
      id,
      messages,
      urlId,
      description,
      timestamp,
      metadata,
      baseRevision: baseRevision(id),
      force,
    });
    rememberRevision(id, saved?.revision);
  };

  try {
    await upload(false);
  } catch (failure) {
    const conflict = failure instanceof StoreRequestError && failure.status === 409 && failure.details.conflict;

    if (conflict) {
      // Someone saved after we loaded. Ask first; "Keep mine" re-sends this exact save, forced.
      const { updatedBy, updatedAt } = failure.details;
      saveConflict.set({
        chatId: id,
        updatedBy: String(updatedBy ?? 'A teammate'),
        updatedAt: typeof updatedAt === 'string' ? updatedAt : null,
        keepMine: async () => {
          await upload(true);
          saveConflict.set(null);
        },
      });
    }

    throw failure;
  }
}

type ServerChat = SavedChat & { revision?: number; access?: 'owner' | 'edit' | 'view'; ownerName?: string };

/** Notes the loaded project's revision (for conflict checks) and the member's access to it. */
function noteLoaded(found: ServerChat | null | undefined): SavedChat {
  if (found?.id) {
    rememberRevision(found.id, found.revision);

    if (found.access) {
      rememberAccess({ chatId: found.id, access: found.access, ownerName: found.ownerName || undefined });
    }
  }

  return (found ?? undefined) as SavedChat;
}

async function loadServerChat(by: 'id' | 'urlId', key: string): Promise<SavedChat> {
  return noteLoaded(await callStore<ServerChat | null>('getChat', { by, key }));
}

/** A route key may be a url id or a record id; url ids win. Messages come back migrated. */
export async function getMessages(db: ChatDatabase, id: string): Promise<SavedChat> {
  const byUrl = await getMessagesByUrlId(db, id);
  return byUrl || getMessagesById(db, id);
}

export async function getMessagesByUrlId(db: ChatDatabase, id: string): Promise<SavedChat> {
  return browserStore.migrateChatMessages(await getMessagesByUrlIdRaw(db, id));
}

/** The record exactly as stored (no message migration). */
export async function getMessagesByUrlIdRaw(db: ChatDatabase, id: string): Promise<SavedChat> {
  return isServerDatabase(db) ? loadServerChat('urlId', id) : browserStore.getMessagesByUrlIdRaw(db, id);
}

export async function getMessagesById(db: ChatDatabase, id: string): Promise<SavedChat> {
  return browserStore.migrateChatMessages(await getMessagesByIdRaw(db, id));
}

/** The record exactly as stored (no message migration). */
export async function getMessagesByIdRaw(db: ChatDatabase, id: string): Promise<SavedChat> {
  return isServerDatabase(db) ? loadServerChat('id', id) : browserStore.getMessagesByIdRaw(db, id);
}

/** Removes a chat with all its snapshots. */
export async function deleteById(db: ChatDatabase, id: string): Promise<void> {
  if (isServerDatabase(db)) {
    await callStore('deleteChat', { id });
  } else {
    await browserStore.deleteById(db, id);
  }
}

/** Saves a new chat under the next free id (and url id when asked for or `ensureUrlId`). */
export async function createChatWithNextId(db: ChatDatabase, ...args: CreateArgs): Promise<browserStore.CreatedChat> {
  if (!isServerDatabase(db)) {
    return browserStore.createChatWithNextId(db, ...args);
  }

  const [messages, urlId, description, metadata, ensureUrlId = false] = args;
  const request = { messages, urlId, description, metadata, ensureUrlId };
  const created = await callStore<browserStore.CreatedChat>('createChat', request);

  // A brand-new project starts at revision 0 and belongs to whoever made it.
  rememberRevision(created.id, 0);
  rememberAccess({ chatId: created.id, access: 'owner' });

  return created;
}

const requireChat = async (db: ChatDatabase, id: string) => {
  const stored: SavedChat | undefined = await getMessagesByIdRaw(db, id);

  if (stored) {
    return stored;
  }

  throw new Error('Chat not found');
};

/** New chat holding the transcript up to and including `messageId`; resolves to its url id. */
export async function forkChat(db: ChatDatabase, chatId: string, messageId: string): Promise<string> {
  const source = await requireChat(db, chatId);
  const cut = source.messages.findIndex(({ id }) => id === messageId);
  const missing = cut < 0;

  if (missing) {
    throw new Error(NO_MESSAGE);
  }

  const title = source.description ? `${source.description} (fork)` : 'Forked chat';

  return createChatFromMessages(db, title, source.messages.slice(0, cut + 1));
}

/** New chat with the whole transcript of `id`; resolves to its url id. */
export async function duplicateChat(db: ChatDatabase, id: string): Promise<string> {
  const source = await requireChat(db, id);
  return createChatFromMessages(db, `${source.description || 'Chat'} (copy)`, source.messages);
}

/** Creates a chat that always has a url id and resolves to that url id. */
export async function createChatFromMessages(db: ChatDatabase, title: string, list: Message[], meta?: IChatMetadata) {
  const made = await createChatWithNextId(db, list, undefined, title, meta, true);
  return made.urlId ?? made.id;
}

/** Renames a chat, keeping everything else as stored. */
export async function updateChatDescription(db: ChatDatabase, id: string, description: string): Promise<void> {
  const { messages, urlId, timestamp, metadata } = await requireChat(db, id);

  if (!description.trim()) {
    throw new Error(EMPTY_TITLE);
  }

  await setMessages(db, id, messages, urlId, description, timestamp, metadata);
}

/** The project files saved at the latest checkpoint. */
export async function getSnapshot(db: ChatDatabase, chatId: string): Promise<Snapshot | undefined> {
  if (!isServerDatabase(db)) {
    return browserStore.getSnapshot(db, chatId);
  }

  const latest = await callStore<Snapshot | null>('getSnapshot', { chatId });

  return latest ?? undefined;
}

/** The archived snapshot of the latest message in `messages` that has one. */
export async function getArchivedSnapshot(db: ChatDatabase, chatId: string, messages: Message[]) {
  if (!isServerDatabase(db)) {
    return browserStore.getArchivedSnapshot(db, chatId, messages);
  }

  if (messages.length === 0) {
    return undefined;
  }

  const available = await callStore<string[]>('listArchivedSnapshotIds', { chatId });
  const messageId = latestCheckpoint(messages, available);

  if (messageId === undefined) {
    return undefined;
  }

  const found = await callStore<Snapshot | null>('getArchivedSnapshot', { chatId, messageId });

  return found ?? undefined;
}

/** Saves the latest checkpoint's files. */
export async function setSnapshot(db: ChatDatabase, chatId: string, snapshot: Snapshot): Promise<void> {
  if (isServerDatabase(db)) {
    await callStore('setSnapshot', { chatId, snapshot });
  } else {
    await browserStore.setSnapshot(db, chatId, snapshot);
  }
}

/* Team-store only: chats.ts deletes everything at once; writeServerBackup puts chats back. */

export function deleteOwnServerChats(): Promise<{ chats: SavedChat[]; snapshots: SnapshotRecord[] }> {
  return callStore('deleteOwnChats');
}

type BackupOptions = { replace?: boolean; snapshots?: SnapshotRecord[] };

export function writeServerBackup(chats: readonly unknown[], { replace, snapshots }: BackupOptions) {
  const payload = { chats, replace: replace === true, snapshots: snapshots ?? [] };

  return callStore<{ written: number; skipped: number }>('writeBackup', payload);
}
