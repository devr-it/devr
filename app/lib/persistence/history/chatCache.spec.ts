import * as fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as cache from './chatCache';
import type * as store from '~/lib/persistence/storage/db';

type ChatDatabase = store.ChatDatabase;

// The two database reads the cache wraps, replaced so each test decides what they return.
const reads = vi.hoisted(() => ({
  getMessages: vi.fn<typeof store.getMessages>(),
  getSnapshot: vi.fn<typeof store.getSnapshot>(),
}));

vi.mock('~/lib/persistence/storage/db', () => reads);

const { getMessages: readMessages, getSnapshot: readSnapshot } = reads;
const { getCachedMessages, getCachedSnapshot, prefetchChat } = cache;

/** Empties the cache and forgets every scripted database answer. */
function startClean() {
  cache.invalidateChatCache();
  readMessages.mockReset();
  readSnapshot.mockReset();
}

/** Each call gives a distinct identity, which is all the cache keys on. */
const newDatabase = () => ({}) as unknown as ChatDatabase;

const chatRecord = (id: string, extra: Record<string, unknown> = {}) =>
  ({ id, urlId: `url-${id}`, messages: [], timestamp: '2026-01-01T00:00:00.000Z', ...extra }) as any;

const snapshotOf = (chatIndex: string) => ({ chatIndex, files: {} }) as any;

/** Lets queued promise callbacks (prefetch chains) run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(startClean);

describe('getCachedMessages / getCachedSnapshot', () => {
  it('reads each id from the database once and reuses the promise afterwards', async () => {
    const database = newDatabase();
    readMessages.mockResolvedValue(chatRecord('a'));
    readSnapshot.mockResolvedValue(snapshotOf('m1'));

    const [first, second] = await Promise.all([getCachedMessages(database, 'a'), getCachedMessages(database, 'a')]);
    await getCachedSnapshot(database, 'a');
    await getCachedSnapshot(database, 'a');

    expect(first).toBe(second);
    expect(readMessages).toHaveBeenCalledTimes(1);
    expect(readSnapshot).toHaveBeenCalledTimes(1);
  });

  it('forgets a failed read so the next call retries', async () => {
    const database = newDatabase();
    readMessages.mockRejectedValueOnce(new Error('locked')).mockResolvedValueOnce(chatRecord('a'));

    await expect(getCachedMessages(database, 'a')).rejects.toThrow('locked');
    await settle();
    await expect(getCachedMessages(database, 'a')).resolves.toMatchObject({ id: 'a' });
    expect(readMessages).toHaveBeenCalledTimes(2);
  });

  it('keeps the same chat id separate for different database connections', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2, max: 6 }), fc.string(), async (count, chatId) => {
        startClean();

        const databases = Array.from({ length: count }, newDatabase);
        const labelOf = (database: ChatDatabase) => `db-${databases.indexOf(database)}`;
        readMessages.mockImplementation(async (database) => chatRecord(chatId, { description: labelOf(database) }));
        readSnapshot.mockImplementation(async (database) => snapshotOf(labelOf(database)));

        for (const [index, database] of databases.entries()) {
          expect((await getCachedMessages(database, chatId)).description).toBe(`db-${index}`);
          expect((await getCachedSnapshot(database, chatId))?.chatIndex).toBe(`db-${index}`);

          // A repeat read still returns this connection's own record.
          expect((await getCachedMessages(database, chatId)).description).toBe(`db-${index}`);
        }

        expect(readMessages).toHaveBeenCalledTimes(count);
        expect(readSnapshot).toHaveBeenCalledTimes(count);
      }),
    );
  });
});

describe('dropping cached chats', () => {
  it('drops one id across every connection and for both messages and snapshot', async () => {
    const left = newDatabase();
    const right = newDatabase();
    readMessages.mockResolvedValue(chatRecord('a'));
    readSnapshot.mockResolvedValue(snapshotOf('m'));

    const warm = () =>
      Promise.all([
        getCachedMessages(left, 'a'),
        getCachedMessages(right, 'a'),
        getCachedSnapshot(left, 'a'),
        getCachedSnapshot(right, 'a'),
      ]);

    await warm();
    cache.invalidateChatCache('a');
    await warm();

    expect(readMessages).toHaveBeenCalledTimes(4);
    expect(readSnapshot).toHaveBeenCalledTimes(4);
  });

  it('leaves other ids cached when one id is invalidated', async () => {
    const database = newDatabase();
    readMessages.mockImplementation(async (_database, id) => chatRecord(id));

    await getCachedMessages(database, 'a');
    await getCachedMessages(database, 'b');
    cache.invalidateChatCache('a');
    await getCachedMessages(database, 'a');
    await getCachedMessages(database, 'b');

    expect(readMessages.mock.calls.map(([, id]) => id)).toEqual(['a', 'b', 'a']);
  });

  it('clears everything when called without an id', async () => {
    const database = newDatabase();
    readMessages.mockImplementation(async (_database, id) => chatRecord(id));

    await getCachedMessages(database, 'a');
    await getCachedMessages(database, 'b');
    cache.invalidateChatCache(); // no id: everything goes
    await getCachedMessages(database, 'a');
    await getCachedMessages(database, 'b');

    expect(readMessages).toHaveBeenCalledTimes(4);
  });
});

describe('prefetchChat', () => {
  it('ignores a missing database or empty id', () => {
    prefetchChat(undefined, 'a');
    prefetchChat(newDatabase(), '');

    expect(readMessages).not.toHaveBeenCalled();
    expect(readSnapshot).not.toHaveBeenCalled();
  });

  it('loads the snapshot under the stored chat id when only a url id is known', async () => {
    const database = newDatabase();
    readMessages.mockResolvedValue(chatRecord('rec-1', { urlId: 'my-app' }));
    readSnapshot.mockResolvedValue(snapshotOf('m9'));

    prefetchChat(database, 'my-app');
    await settle();

    expect(readMessages).toHaveBeenCalledWith(database, 'my-app');
    expect(readSnapshot).toHaveBeenCalledWith(database, 'rec-1');

    // The later reads are served from the warmed cache.
    expect(await getCachedMessages(database, 'my-app')).toMatchObject({ id: 'rec-1' });
    expect(await getCachedSnapshot(database, 'rec-1')).toEqual(snapshotOf('m9'));
    expect(readMessages).toHaveBeenCalledTimes(1);
    expect(readSnapshot).toHaveBeenCalledTimes(1);
  });

  it('starts the snapshot read immediately when the record id is supplied', () => {
    const database = newDatabase();
    readMessages.mockReturnValue(new Promise(() => undefined));
    readSnapshot.mockResolvedValue(snapshotOf('m1'));

    prefetchChat(database, 'my-app', 'rec-1');

    expect(readMessages).toHaveBeenCalledWith(database, 'my-app');
    expect(readSnapshot).toHaveBeenCalledWith(database, 'rec-1');
  });

  it('does not read a snapshot when the chat is not found', async () => {
    readMessages.mockResolvedValue(undefined as any);

    prefetchChat(newDatabase(), 'missing');
    await settle();

    expect(readSnapshot).not.toHaveBeenCalled();
  });

  it('swallows read failures instead of raising unhandled rejections', async () => {
    readMessages.mockRejectedValue(new Error('boom'));
    readSnapshot.mockRejectedValue(new Error('boom'));

    expect(() => prefetchChat(newDatabase(), 'a')).not.toThrow();
    expect(() => prefetchChat(newDatabase(), 'b', 'rec-b')).not.toThrow();
    await settle();
  });

  it('coalesces repeated prefetches into one read per store, keyed by the stored id', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string(), fc.string(), fc.boolean(), async (slug, recordSuffix, recordKnown) => {
        startClean();

        const database = newDatabase();
        const urlId = `u-${slug}`;
        const recordId = `r-${recordSuffix}`;
        readMessages.mockResolvedValue(chatRecord(recordId, { urlId }));
        readSnapshot.mockResolvedValue(snapshotOf('x'));

        prefetchChat(database, urlId, recordKnown ? recordId : undefined);
        prefetchChat(database, urlId, recordKnown ? recordId : undefined);

        expect(await getCachedMessages(database, urlId)).toMatchObject({ id: recordId });
        expect(await getCachedSnapshot(database, recordId)).toEqual(snapshotOf('x'));
        expect(readMessages.mock.calls).toEqual([[database, urlId]]);
        expect(readSnapshot.mock.calls).toEqual([[database, recordId]]);
      }),
    );
  });
});

it('does not repopulate snapshots from a stale hover after invalidation', async () => {
  const database = newDatabase();
  readMessages.mockResolvedValue(chatRecord('record'));
  prefetchChat(database, 'old-url');
  cache.invalidateChatCache('old-url');
  await settle();
  expect(readSnapshot).not.toHaveBeenCalled();
});
