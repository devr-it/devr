import { isServerDatabase, deleteOwnServerChats, type ChatDatabase } from './db';

type Backup = Awaited<ReturnType<typeof deleteOwnServerChats>>;

/**
 * Read and clear both stores inside the same transaction. Only expose the
 * undo payload after IndexedDB confirms that every operation committed.
 */
export async function deleteAllChats(database: ChatDatabase): Promise<Backup> {
  if (isServerDatabase(database)) {
    return deleteOwnServerChats();
  }

  const transaction = database.transaction(['chats', 'snapshots'], 'readwrite');

  return new Promise<Backup>((resolve, reject) => {
    const chats = transaction.objectStore('chats');
    const versions = transaction.objectStore('snapshots');
    transaction.onabort = () => reject(transaction.error ?? new Error('Deleting the chats was cancelled'));

    try {
      const records = chats.getAll();
      const snapshots = versions.getAll();
      transaction.oncomplete = () => resolve({ chats: records.result, snapshots: snapshots.result });
      chats.clear();
      versions.clear();
    } catch (reason) {
      transaction.abort();
      reject(reason);
    }
  });
}
