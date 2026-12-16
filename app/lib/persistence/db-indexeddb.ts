import type { UIMessage as Message } from 'ai';
import { migrateLegacyMessages as upgradeMessages } from './messageMigration';
import type { Snapshot, SnapshotRecord } from './types';
import type { ChatHistoryItem as SavedChat } from './useChatHistory';
import { createScopedLogger as scopedLogger } from '~/utils/logger';

/*
 * Chats and their file snapshots, kept in this browser's IndexedDB.
 *
 * People already have data saved in this layout, so it is fixed:
 *   chats      keyPath 'id'; unique indexes 'id' and 'urlId'
 *   snapshots  keyPath 'chatId'. The current snapshot sits under the plain chat
 *              id; when a newer checkpoint replaces it, the old one is kept
 *              under the compound key [chatId, messageId].
 *
 * db.ts wraps this module, adds fork/duplicate/rename on top, and switches to
 * the team store when that is enabled.
 */

/** Where an imported chat's repository came from. */
export type IChatMetadata = { gitUrl: string; gitBranch?: string };

type Maybe = string | undefined;

/** setMessages' arguments after the handle, in the order both stores take them. */
export type ChatSaveArgs = [
  id: string,
  messages: Message[],
  urlId?: Maybe,
  title?: Maybe,
  savedAt?: Maybe,
  extra?: IChatMetadata,
];

/** createChatWithNextId's arguments after the handle. */
export type ChatCreateArgs = [
  messages: Message[],
  urlId?: Maybe,
  title?: Maybe,
  extra?: IChatMetadata,
  needsUrl?: boolean,
];

/** The ids a newly created chat was saved under. */
export type CreatedChat = { id: string; urlId?: string };

/** Name of the browser database holding saved chats. */
export const HISTORY_DB = 'devrHistory';

const SCHEMA_VERSION = 2;
const CHAT_STORE = 'chats';
const SNAPSHOT_STORE = 'snapshots';

const log = scopedLogger('ChatHistory');

const nowIso = () => new Date().toISOString();

/* ---------- transactions ---------- */

/**
 * Opens a transaction, lets `work` queue requests on it, and resolves only when
 * it commits, so "saved" really means saved. `work` reports its answer via
 * `finish`. Keep `work` callback-style: awaiting a promise inside it can let
 * the transaction commit before the next request is queued.
 */
type Work<T> = (tx: IDBTransaction, finish: (answer: T) => void) => void;

function transact<T>(db: IDBDatabase, scope: string | string[], txMode: IDBTransactionMode, work: Work<T>) {
  const mode = txMode;

  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(scope, mode);

    let answer: T | undefined;

    tx.oncomplete = () => resolve(answer as T);

    // Any failed request aborts the transaction; its error is then on tx.error.
    tx.onabort = () => reject(tx.error ?? new Error(`IndexedDB ${mode} transaction was aborted`));

    try {
      work(tx, (value) => {
        answer = value;
      });
    } catch (failure) {
      tx.abort();
      reject(failure);
    }
  });
}

/** A single request on one store, in a read-only transaction of its own. */
function readOne<T>(db: IDBDatabase, storeName: string, query: (store: IDBObjectStore) => IDBRequest<T>) {
  return transact<T>(db, storeName, 'readonly', (tx, finish) => {
    const pending = query(tx.objectStore(storeName));
    pending.onsuccess = () => finish(pending.result);
  });
}

/** Collects every key of a store or index (for an index: the index keys) and hands them to `use`. */
function collectKeys(source: IDBObjectStore | IDBIndex, use: (keys: IDBValidKey[]) => void) {
  const found: IDBValidKey[] = [];
  const walk = source.openKeyCursor();

  walk.onsuccess = () => {
    const position = walk.result;

    if (!position) {
      use(found);
      return;
    }

    found.push(position.key);
    position.continue();
  };
}

/** Matches every archived [chatId, messageId] key of one chat, but not the plain chatId key. */
const archivedKeysOf = (chatId: string) => IDBKeyRange.bound([chatId], [chatId, []], true, true);

function removeAllSnapshots(snapshots: IDBObjectStore, chatId: string) {
  snapshots.delete(chatId);
  snapshots.delete(archivedKeysOf(chatId));
}

/* ---------- opening ---------- */

function openHistory(version?: number) {
  return new Promise<IDBDatabase>((settle, fail) => {
    const opening = version === undefined ? indexedDB.open(HISTORY_DB) : indexedDB.open(HISTORY_DB, version);

    opening.onupgradeneeded = ({ oldVersion }) => {
      const database = opening.result;
      const has = (name: string) => database.objectStoreNames.contains(name);

      if (oldVersion < 1 && !has(CHAT_STORE)) {
        const chats = database.createObjectStore(CHAT_STORE, { keyPath: 'id' });

        for (const field of ['id', 'urlId']) {
          chats.createIndex(field, field, { unique: true });
        }
      }

      if (oldVersion < 2 && !has(SNAPSHOT_STORE)) {
        database.createObjectStore(SNAPSHOT_STORE, { keyPath: 'chatId' });
      }
    };

    opening.onsuccess = () => settle(opening.result);
    opening.onerror = () => fail(opening.error);
  });
}

/** Opens (creating or upgrading) the history database. Resolves to undefined instead of rejecting. */
export async function openDatabase(): Promise<IDBDatabase | undefined> {
  const supported = typeof globalThis.indexedDB !== 'undefined';

  if (!supported) {
    return undefined;
  }

  try {
    return await openHistory(SCHEMA_VERSION);
  } catch (failure) {
    // A newer build has already upgraded it; its stores include ours, so open it as it is.
    if ((failure as DOMException | null)?.name === 'VersionError') {
      return openHistory().catch((retryFailure) => {
        log.error(retryFailure);
        return undefined;
      });
    }

    log.error(failure);

    return undefined;
  }
}

/* ---------- chats ---------- */

/*
 * A copy of the chat with its messages brought up to the current format.
 * Stored records only change on explicit writes: read-modify-write helpers and
 * exports use the *Raw readers so older chats keep their exact saved shape.
 */
export function migrateChatMessages(chat: SavedChat): SavedChat {
  if (chat && Array.isArray(chat.messages)) {
    return { ...chat, messages: upgradeMessages(chat.messages) } as SavedChat;
  }

  return chat;
}

export async function hasChats(db: IDBDatabase): Promise<boolean> {
  const firstKey = await readOne(db, CHAT_STORE, (store) => store.getAllKeys(null, 1));
  return firstKey.length !== 0;
}

/** Every record as stored, unmigrated (sidebar and backups). */
export function getAllChatRecords(db: IDBDatabase): Promise<SavedChat[]> {
  return readOne(db, CHAT_STORE, (store) => store.getAll() as IDBRequest<SavedChat[]>);
}

export function getMessagesByUrlIdRaw(db: IDBDatabase, urlId: string): Promise<SavedChat> {
  return readOne(db, CHAT_STORE, (store) => store.index('urlId').get(urlId));
}

export function getMessagesByIdRaw(db: IDBDatabase, id: string): Promise<SavedChat> {
  return readOne(db, CHAT_STORE, (store) => store.get(id));
}

export async function setMessages(db: IDBDatabase, ...args: ChatSaveArgs): Promise<void> {
  const [id, messages, urlId, description, savedAt, metadata] = args;

  if (savedAt && Number.isNaN(Date.parse(savedAt))) {
    throw new Error('Invalid timestamp');
  }

  const record: SavedChat = { id, messages, urlId, description, metadata, timestamp: savedAt ?? nowIso() };

  await transact<void>(db, CHAT_STORE, 'readwrite', (tx) => {
    tx.objectStore(CHAT_STORE).put(record);
  });
}

/** Removes a chat and every snapshot it has, current and archived, in one transaction. */
export async function deleteById(db: IDBDatabase, id: string) {
  const stores = [CHAT_STORE, SNAPSHOT_STORE];

  await transact<void>(db, stores, 'readwrite', (tx) => {
    tx.objectStore(CHAT_STORE).delete(id);
    removeAllSnapshots(tx.objectStore(SNAPSHOT_STORE), id);
  });
}

/** Smallest decimal id above every numeric id in use that is not already taken as an id or url id. */
function nextFreeId(ids: IDBValidKey[], taken: Set<string>): string {
  // BigInt, because stored ids can be larger than Number.MAX_SAFE_INTEGER.
  let candidate = ids.reduce<bigint>((highest, key) => {
    if (typeof key !== 'string' || !/^\d+$/.test(key)) {
      return highest;
    }

    const value = BigInt(key);

    return value >= highest ? value + 1n : highest;
  }, 1n);

  while (taken.has(candidate.toString())) {
    candidate += 1n;
  }

  return candidate.toString();
}

/** `base`, or `base-2`, `base-3`, ... whichever is first not in `taken`. */
function freeVariant(base: string, taken: Set<string>): string {
  let suffix = 1;
  let candidate = base;

  while (taken.has(candidate)) {
    suffix += 1;
    candidate = `${base}-${suffix}`;
  }

  return candidate;
}

/**
 * Allocates the next id and saves the chat in a single readwrite transaction.
 * IndexedDB serialises overlapping readwrite transactions on a store, so
 * parallel creators (a bulk import, say) each see the ids written before them.
 *
 * /chat/:key accepts both ids and url ids, so they share one namespace: a new
 * id avoids every existing id and url id, and a url id gets "-2", "-3", ...
 * until free. A url id is only set when one is given or `ensureUrlId` is true.
 */
export async function createChatWithNextId(db: IDBDatabase, ...args: ChatCreateArgs): Promise<CreatedChat> {
  const [messages, urlId, description, metadata, ensureUrlId = false] = args;

  const created = await transact<CreatedChat>(db, CHAT_STORE, 'readwrite', (tx, finish) => {
    const chats = tx.objectStore(CHAT_STORE);

    collectKeys(chats, (ids) => {
      collectKeys(chats.index('urlId'), (urlIds) => {
        const taken = new Set<string>();

        for (const key of [...ids, ...urlIds]) {
          if (typeof key === 'string') {
            taken.add(key);
          }
        }

        const id = nextFreeId(ids, taken);
        const wantsUrl = Boolean(urlId) || ensureUrlId;
        const assignedUrl = wantsUrl ? freeVariant(urlId || id, taken) : undefined;

        chats.add({ id, messages, urlId: assignedUrl, description, timestamp: nowIso(), metadata } satisfies SavedChat);
        finish({ id, urlId: assignedUrl });
      });
    });
  });

  if (!created) {
    throw new Error('Chat creation transaction completed without creating a chat');
  }

  return created;
}

/* ---------- snapshots ---------- */

export const getSnapshot = (db: IDBDatabase, chatId: string): Promise<Snapshot | undefined> =>
  readOne<SnapshotRecord | undefined>(db, SNAPSHOT_STORE, (store) => store.get(chatId)).then((row) => row?.snapshot);

/** The archived snapshot for the latest message in `messages` that has one. */
export async function getArchivedSnapshot(db: IDBDatabase, chatId: string, messages: Message[]) {
  return transact<Snapshot | undefined>(db, SNAPSHOT_STORE, 'readonly', (tx, finish) => {
    const snapshots = tx.objectStore(SNAPSHOT_STORE);
    const keyQuery = snapshots.getAllKeys(archivedKeysOf(chatId));

    keyQuery.onsuccess = () => {
      const archivedFor = new Set((keyQuery.result as Array<[string, string]>).map((key) => key[1]));

      let match: string | undefined;

      for (let index = messages.length - 1; index >= 0 && match === undefined; index--) {
        if (archivedFor.has(messages[index].id)) {
          match = messages[index].id;
        }
      }

      if (match === undefined) {
        return;
      }

      const lookup = snapshots.get([chatId, match]);
      lookup.onsuccess = () => finish((lookup.result as SnapshotRecord | undefined)?.snapshot);
    };
  });
}

/** Stores the current snapshot. The one it replaces is archived when it was taken at a different message. */
export async function setSnapshot(db: IDBDatabase, chatId: string, snapshot: Snapshot) {
  await transact<void>(db, SNAPSHOT_STORE, 'readwrite', (tx) => {
    const snapshots = tx.objectStore(SNAPSHOT_STORE);
    const current = snapshots.get(chatId);

    current.onsuccess = () => {
      const replaced = (current.result as SnapshotRecord | undefined)?.snapshot;

      if (replaced !== undefined && replaced.chatIndex !== snapshot.chatIndex) {
        const archived: SnapshotRecord = { chatId: [chatId, replaced.chatIndex], snapshot: replaced };
        snapshots.put(archived);
      }

      const latest: SnapshotRecord = { chatId, snapshot };
      snapshots.put(latest);
    };
  });
}
