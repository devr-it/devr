import { getMessages, getSnapshot } from '~/lib/persistence/storage/db';

/**
 * Read through one slot per record and connection. Invalidating a record
 * detaches its pending reads, including any follow-up snapshot request.
 */
type Database = Parameters<typeof getMessages>[0];
type Slot = { messages?: ReturnType<typeof getMessages>; snapshot?: ReturnType<typeof getSnapshot> };

const entries = new Map<string, WeakMap<Database, Slot>>();

function slotFor(db: Database, id: string): Slot {
  let connections = entries.get(id);

  if (!connections) {
    connections = new WeakMap();
    entries.set(id, connections);
  }

  let slot = connections.get(db);

  if (!slot) {
    slot = {};
    connections.set(db, slot);
  }

  return slot;
}

export async function getCachedMessages(db: Database, id: string) {
  const slot = slotFor(db, id);
  return (slot.messages ??= getMessages(db, id).catch((error) => {
    delete slot.messages;
    throw error;
  }));
}

export async function getCachedSnapshot(db: Database, id: string) {
  const slot = slotFor(db, id);
  return (slot.snapshot ??= getSnapshot(db, id).catch((error) => {
    delete slot.snapshot;
    throw error;
  }));
}

async function warm(db: Database, id: string, recordId?: string) {
  const owner = slotFor(db, id);
  const chat = getCachedMessages(db, id);

  if (recordId) {
    await Promise.all([chat, getCachedSnapshot(db, recordId)]);
    return;
  }

  const record = await chat;

  if (record && entries.get(id)?.get(db) === owner) {
    await getCachedSnapshot(db, record.id);
  }
}

export function prefetchChat(db: Database | undefined, id: string, recordId?: string) {
  // Hovering is speculative. A subsequent foreground read will retry a failed load.
  if (db && id) {
    void warm(db, id, recordId).catch(() => undefined);
  }
}

export function invalidateChatCache(id?: string) {
  if (id) {
    entries.delete(id);
  } else {
    entries.clear();
  }
}
