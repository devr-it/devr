import { getMessages, getSnapshot, type ChatDatabase } from './db';
import type { Snapshot } from './types';

type StoredChat = Awaited<ReturnType<typeof getMessages>>;

/*
 * Reads started ahead of time (on hover in the sidebar), keyed by chat id and
 * then by database, so opening the chat reuses the read already in flight.
 * A failed read is forgotten so the next attempt goes to storage again.
 */

type ReadsById<T> = Map<string, WeakMap<ChatDatabase, Promise<T>>>;

const chatReads: ReadsById<StoredChat> = new Map();
const snapshotReads: ReadsById<Snapshot | undefined> = new Map();

function remembered<T>(
  reads: ReadsById<T>,
  db: ChatDatabase,
  id: string,
  load: (db: ChatDatabase, id: string) => Promise<T>,
): Promise<T> {
  const perDb = reads.get(id) ?? new WeakMap<ChatDatabase, Promise<T>>();
  reads.set(id, perDb);

  const inFlight = perDb.get(db);

  if (inFlight) {
    return inFlight;
  }

  const read = load(db, id);
  perDb.set(db, read);
  read.catch(() => perDb.delete(db));

  return read;
}

/** Messages for a chat, sharing any read that is already under way. */
export async function getCachedMessages(database: ChatDatabase, id: string): Promise<StoredChat> {
  return remembered(chatReads, database, id, getMessages);
}

/** The saved files for a chat, sharing any read that is already under way. */
export async function getCachedSnapshot(database: ChatDatabase, id: string): Promise<Snapshot | undefined> {
  return remembered(snapshotReads, database, id, getSnapshot);
}

const ignore = () => undefined;

/**
 * Starts loading a chat (and its saved files) before it is opened. When the
 * snapshot's record id is not known yet it is taken from the loaded chat.
 */
export function prefetchChat(database: ChatDatabase | undefined, id: string, recordId?: string) {
  if (!database || !id) {
    return;
  }

  const chat = getCachedMessages(database, id);

  if (!recordId) {
    chat.then((loaded) => loaded && getCachedSnapshot(database, loaded.id)).catch(ignore);
    return;
  }

  getCachedSnapshot(database, recordId).catch(ignore);
  chat.catch(ignore);
}

/** Forgets cached reads for one chat, or for every chat when no id is given. */
export function invalidateChatCache(id?: string) {
  if (id === undefined || id === '') {
    chatReads.clear();
    snapshotReads.clear();

    return;
  }

  chatReads.delete(id);
  snapshotReads.delete(id);
}
