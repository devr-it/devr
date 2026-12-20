import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';

const deleteOwnServerChats = vi.hoisted(() => vi.fn(async () => ({ chats: [], snapshots: [] })));

vi.mock('./db', async (original) => ({ ...(await original<typeof import('./db')>()), deleteOwnServerChats }));

const { deleteAllChats } = await import('./chats');
const { getAllChatRecords, openDatabase, setMessages, setSnapshot, getSnapshot } = await import('./db');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('deleteAllChats', () => {
  it('empties the browser stores and hands back what it removed', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());

    const db = (await openDatabase())!;

    try {
      await setMessages(db, 'one', [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'hi' }] }], 'one');
      await setSnapshot(db, 'one', { chatIndex: 'm', files: {} });

      const removed = await deleteAllChats(db);

      expect(removed.chats.map((chat) => chat.id)).toEqual(['one']);
      expect(removed.snapshots).toHaveLength(1);
      expect(await getAllChatRecords(db)).toEqual([]);
      expect(await getSnapshot(db, 'one')).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('asks a team server to delete only the member’s own chats', async () => {
    const result = await deleteAllChats({ kind: 'team-server' } as Parameters<typeof deleteAllChats>[0]);

    expect(deleteOwnServerChats).toHaveBeenCalledOnce();
    expect(result).toEqual({ chats: [], snapshots: [] });
  });
});
