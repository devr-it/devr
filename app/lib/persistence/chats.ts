import { deleteOwnServerChats, isServerDatabase, type ChatDatabase } from './db';

/*
 * "Delete all chats" from settings. Whatever is removed comes back to the
 * caller, so the page can offer to put it all back.
 */

type Removed = Awaited<ReturnType<typeof deleteOwnServerChats>>;

/** Empties the chat and snapshot stores together and reports what they held once the write has landed. */
function emptyLocalStores(db: IDBDatabase): Promise<Removed> {
  const storeNames = ['chats', 'snapshots'] as const;
  const tx = db.transaction([...storeNames], 'readwrite');

  const [chatRows, snapshotRows] = storeNames.map((storeName) => {
    const store = tx.objectStore(storeName);
    const rows = store.getAll();
    store.clear();

    return rows;
  });

  return new Promise<Removed>((done, fail) => {
    tx.addEventListener('complete', () => done({ chats: chatRows.result, snapshots: snapshotRows.result }));
    tx.addEventListener('abort', () => fail(tx.error ?? new Error('Deleting the chats was cancelled')));
  });
}

/**
 * Removes every chat with its saved versions. On a team server that means
 * only the signed-in member's own projects; teammates' work is left alone.
 */
export function deleteAllChats(db: ChatDatabase): Promise<Removed> {
  return isServerDatabase(db) ? deleteOwnServerChats() : emptyLocalStores(db);
}
