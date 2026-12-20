/*
 * The storage facade over its two backends.
 *
 * Browser backend: fake-indexeddb, with a brand-new factory for every case so
 * no record survives from one case to the next.
 * Team backend: a server handle passed in directly, with fetch replaced by a
 * small router that records each /api/store operation it receives.
 */
import type * as Ai from 'ai';
import * as fakeIdb from 'fake-indexeddb';
import * as fc from 'fast-check';
import { vi, it, expect, describe, afterEach, beforeEach } from 'vitest';
import * as store from './db';
import * as browserLayer from './db-indexeddb';
import * as live from '~/lib/common/messages/conversation';
import * as mm from '~/lib/persistence/messages/messageMigration';
import * as collab from '~/lib/stores/collab';

type Turn = Ai.UIMessage;

const say = (id: string, words = `said ${id}`): Turn => ({ id, role: 'user', parts: [{ type: 'text', text: words }] });
const turns = (...ids: string[]) => ids.map((id) => say(id));

function checkpoint(atMessage: string, html = `<h1>${atMessage}</h1>`) {
  return {
    chatIndex: atMessage,
    files: { '/home/project/page.html': { type: 'file' as const, isBinary: false, content: html } },
  };
}

function useFreshFactory() {
  vi.stubGlobal('indexedDB', new fakeIdb.IDBFactory());
  vi.stubGlobal('IDBKeyRange', fakeIdb.IDBKeyRange);
}

async function openBrowserStore() {
  const handle = await store.openDatabase();

  if (!handle || store.isServerDatabase(handle)) {
    throw new Error('expected an IndexedDB handle');
  }

  return handle;
}

/** Opens the history database at `version` directly, as a newer build would, then closes it. */
function reopenAtVersion(version: number) {
  return new Promise<void>((done, fail) => {
    const opening = indexedDB.open(browserLayer.HISTORY_DB, version);

    opening.addEventListener('success', () => {
      opening.result.close();
      done();
    });
    opening.addEventListener('error', () => fail(opening.error));
  });
}

const idsOf = (list: Array<{ id: string }>) => list.map((entry) => entry.id);

afterEach(() => void vi.unstubAllGlobals());

/** The handle opened for the current case by freshStorePerCase. */
let db: IDBDatabase;

async function openFresh() {
  useFreshFactory();
  db = await openBrowserStore();
}

function freshStorePerCase() {
  beforeEach(openFresh);

  afterEach(() => db.close());
}

describe('IndexedDB backend: opening', () => {
  it('gives undefined when the browser has no IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined);

    expect(await store.openDatabase()).toBeUndefined();
  });

  it('opens the history database as a browser handle when there is no window', async () => {
    useFreshFactory();

    const handle = await openBrowserStore();

    expect(store.isServerDatabase(handle)).toBe(false);
    expect(handle.name).toBe(browserLayer.HISTORY_DB);
    handle.close();
  });

  it('still opens, and reads old chats, after a newer build raised the version', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 3, max: 40 }), fc.string({ maxLength: 30 }), async (version, words) => {
        useFreshFactory();

        const first = await openBrowserStore();
        await store.setMessages(first, '1', [say('only', words)], 'kept');
        first.close();

        await reopenAtVersion(version);

        const again = await openBrowserStore();

        try {
          expect(again.version).toBe(version);

          const loaded = await store.getMessagesByUrlId(again, 'kept');

          expect(live.getMessageText(loaded.messages[0])).toBe(words);
        } finally {
          again.close();
        }
      }),
      { numRuns: 15 },
    );
  });
});

describe('IndexedDB backend: records', () => {
  freshStorePerCase();

  it('says there are no chats until one is saved', async () => {
    expect(await store.hasChats(db)).toBe(false);
    await store.setMessages(db, '42', []);
    expect(await store.hasChats(db)).toBe(true);
  });

  it('rejects a timestamp it cannot parse and saves nothing', async () => {
    await expect(store.setMessages(db, '1', [], undefined, undefined, 'last tuesday')).rejects.toThrow(
      /Invalid timestamp/,
    );
    expect(await store.hasChats(db)).toBe(false);
  });

  it('keeps the given timestamp, url id and description, and a rename changes only the description', async () => {
    const when = '2024-11-05T08:30:00.000Z';

    await store.setMessages(db, '1', [], 'cafe-menu', 'Cafe menu', when);
    await store.updateChatDescription(db, '1', 'Cafe menu v2');

    const saved = await store.getMessagesById(db, '1');

    expect([saved.urlId, saved.description, saved.timestamp]).toEqual(['cafe-menu', 'Cafe menu v2', when]);
  });

  it('refuses a blank new name and a rename of a chat that does not exist', async () => {
    await store.setMessages(db, '1', [], undefined, 'Named');

    await expect(store.updateChatDescription(db, '1', '\t  ')).rejects.toThrow(/cannot be empty/);
    await expect(store.updateChatDescription(db, 'ghost', 'Anything')).rejects.toThrow(/Chat not found/);
  });

  it('looks a route key up as a url id first and as a record id second', async () => {
    // Record 5 is published at url "6", and record 6 at url "7".
    await store.setMessages(db, '5', [], '6');
    await store.setMessages(db, '6', [], '7');

    expect((await store.getMessages(db, '6')).id).toBe('5');
    expect((await store.getMessagesById(db, '6')).id).toBe('6');
    expect((await store.getMessages(db, '5')).id).toBe('5');
  });

  it('lists every stored chat', async () => {
    await store.setMessages(db, '3', turns('a'));
    await store.setMessages(db, '4', turns('b'), 'four');

    expect(idsOf(await store.getAllChatRecords(db)).sort()).toEqual(['3', '4']);
  });

  it('returns migrated messages from the getters', async () => {
    const v4Record = { id: 'old', role: 'assistant', content: 'legacy words' } as unknown as Turn;

    await store.setMessages(db, '9', [v4Record], 'vintage');

    const [loaded] = (await store.getMessages(db, 'vintage')).messages;

    expect(mm.isLegacyV4Message(loaded)).toBe(false);
    expect(live.getMessageText(loaded)).toBe('legacy words');
  });
});

describe('IndexedDB backend: new ids', () => {
  freshStorePerCase();

  it('takes the next number after the highest id and never hands out a taken url', async () => {
    await store.setMessages(db, '1', [], '2');
    await store.setMessages(db, '2', [], '3');

    const first = await store.createChatWithNextId(db, [], '1');
    const second = await store.createChatWithNextId(db, [], first.id);

    expect(first).toStrictEqual({ id: '4', urlId: '1-2' });
    expect(second).toStrictEqual({ id: '5', urlId: '4-2' });
    expect((await store.getMessages(db, second.urlId ?? '')).id).toBe('5');
  });

  it('adds a url only when one is wanted, using the id itself by default', async () => {
    await store.setMessages(db, '3', [], 'bakery');
    await store.setMessages(db, '8', [], '9');

    expect(await store.createChatWithNextId(db, [])).toEqual({ id: '10', urlId: undefined });
    expect(await store.createChatWithNextId(db, [], undefined, undefined, undefined, true)).toEqual({
      id: '11',
      urlId: '11',
    });
    expect(await store.createChatWithNextId(db, [], 'bakery')).toEqual({ id: '12', urlId: 'bakery-2' });
    expect(idsOf(await store.getAllChatRecords(db)).sort()).toEqual(['10', '11', '12', '3', '8']);
  });

  it('counts past the largest safe integer without rounding', async () => {
    await store.setMessages(db, '9007199254741001', []);

    expect(await store.createChatWithNextId(db, [])).toEqual({ id: '9007199254741002' });
  });
});

describe('IndexedDB backend: concurrent creation', () => {
  it('gives parallel creators their own ids and urls, each url leading to its own record', async () => {
    const slug = fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/);
    const bodies = fc.array(fc.string({ maxLength: 20 }), { minLength: 2, maxLength: 6 });

    await fc.assert(
      fc.asyncProperty(slug, bodies, fc.nat(12), async (url, texts, top) => {
        useFreshFactory();

        const db = await openBrowserStore();

        try {
          await store.setMessages(db, String(top + 1), [], url);

          const made = await Promise.all(
            texts.map((text, n) =>
              store.createChatWithNextId(db, [say(`t${n}`, text)], url, undefined, undefined, true),
            ),
          );

          const expectedIds = texts.map((_, n) => String(top + 2 + n));
          const expectedUrls = texts.map((_, n) => `${url}-${n + 2}`);

          expect(idsOf(made).sort()).toEqual([...expectedIds].sort());
          expect(made.map((entry) => entry.urlId).sort()).toEqual([...expectedUrls].sort());

          for (let n = 0; n < made.length; n++) {
            const viaId = await store.getMessagesById(db, made[n].id);

            expect(await store.getMessagesByUrlId(db, made[n].urlId ?? '')).toEqual(viaId);
            expect(live.getMessageText(viaId.messages[0])).toBe(texts[n]);
          }
        } finally {
          db.close();
        }
      }),
      { numRuns: 20 },
    );
  });
});

describe('IndexedDB backend: fork and duplicate', () => {
  freshStorePerCase();

  it('forks the transcript through the chosen message into a new chat', async () => {
    await store.setMessages(db, '1', turns('ask', 'answer', 'followup'), 'quiz', 'Quiz maker');

    const forkUrl = await store.forkChat(db, '1', 'answer');
    const fork = await store.getMessages(db, forkUrl);

    expect(fork.id).not.toBe('1');
    expect(fork.description).toBe('Quiz maker (fork)');
    expect(idsOf(fork.messages)).toEqual(['ask', 'answer']);
  });

  it('gives untitled forks and copies a generic name', async () => {
    await store.setMessages(db, '1', turns('solo'));

    const forkName = (await store.getMessages(db, await store.forkChat(db, '1', 'solo'))).description;
    const copyName = (await store.getMessages(db, await store.duplicateChat(db, '1'))).description;

    expect([forkName, copyName]).toEqual(['Forked chat', 'Chat (copy)']);
  });

  it('copies the whole transcript when duplicating', async () => {
    await store.setMessages(db, '1', turns('m1', 'm2', 'm3'), undefined, 'Weather app');

    const copy = await store.getMessages(db, await store.duplicateChat(db, '1'));

    expect(copy.description).toBe('Weather app (copy)');
    expect(idsOf(copy.messages)).toEqual(['m1', 'm2', 'm3']);
  });

  it('fails clearly for an unknown chat or message', async () => {
    await store.setMessages(db, '1', turns('here'));

    await expect(store.forkChat(db, '1', 'elsewhere')).rejects.toThrow(/Message not found/);
    await expect(store.forkChat(db, '77', 'here')).rejects.toThrow(/Chat not found/);
    await expect(store.duplicateChat(db, '77')).rejects.toThrow(/Chat not found/);
  });
});

describe('IndexedDB backend: checkpoints', () => {
  freshStorePerCase();

  it('archives each replaced checkpoint and finds the latest one in a transcript', async () => {
    // Ids that do not sort in transcript order.
    const transcript = turns('yak', 'bee', 'owl');

    await store.setMessages(db, '1', transcript);

    for (const entry of transcript) {
      await store.setSnapshot(db, '1', checkpoint(entry.id));
    }

    expect(await store.getSnapshot(db, '1')).toEqual(checkpoint('owl'));
    expect(await store.getArchivedSnapshot(db, '1', transcript.slice(0, 1))).toEqual(checkpoint('yak'));
    expect(await store.getArchivedSnapshot(db, '1', transcript)).toEqual(checkpoint('bee'));
  });

  it('replaces in place, without archiving, when the checkpoint message is the same', async () => {
    await store.setSnapshot(db, '1', checkpoint('k', 'draft'));
    await store.setSnapshot(db, '1', checkpoint('k', 'final'));

    expect(await store.getSnapshot(db, '1')).toEqual(checkpoint('k', 'final'));
    expect(await store.getArchivedSnapshot(db, '1', turns('k'))).toBeUndefined();

    await store.setSnapshot(db, '1', checkpoint('l'));

    expect(await store.getArchivedSnapshot(db, '1', turns('k', 'l'))).toEqual(checkpoint('k', 'final'));
  });

  it('removing a chat leaves another chat whose id starts the same untouched', async () => {
    for (const chat of ['7', '70']) {
      await store.setSnapshot(db, chat, checkpoint('p', `${chat}/p`));
      await store.setSnapshot(db, chat, checkpoint('q', `${chat}/q`));
    }

    await store.deleteById(db, '7');

    expect(await store.getSnapshot(db, '7')).toBeUndefined();
    expect(await store.getArchivedSnapshot(db, '7', turns('p'))).toBeUndefined();
    expect(await store.getSnapshot(db, '70')).toEqual(checkpoint('q', '70/q'));
    expect(await store.getArchivedSnapshot(db, '70', turns('p'))).toEqual(checkpoint('p', '70/p'));
  });

  it('removing a chat also removes its latest and archived checkpoints', async () => {
    await store.setMessages(db, '1', turns('p', 'q'));
    await store.setSnapshot(db, '1', checkpoint('p'));
    await store.setSnapshot(db, '1', checkpoint('q'));

    await store.deleteById(db, '1');

    const left = await Promise.all([
      store.getMessagesById(db, '1'),
      store.getSnapshot(db, '1'),
      store.getArchivedSnapshot(db, '1', turns('p')),
    ]);

    expect(left).toEqual([undefined, undefined, undefined]);
  });
});

describe('team backend', () => {
  const teamHandle: store.ServerChatDatabase = { kind: 'team-server', user: null, close: () => undefined };

  type Received = { op: string; args: Record<string, any> };
  type Answer = { status?: number; body: unknown };

  let received: Received[];

  /** Replaces fetch with a router that logs each operation and answers with `reply`. */
  function route(reply: (request: Received) => Answer) {
    const fake = vi.fn(async (_target: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body)) as Received;
      received.push(request);

      const answer = reply(request);

      return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
    });

    vi.stubGlobal('fetch', fake);

    return fake;
  }

  const ok = (result: unknown): Answer => ({ body: { result } });

  beforeEach(() => {
    received = [];
    collab.saveConflict.set(null);
    collab.projectAccess.set(null);
  });

  it('treats only team handles as server databases', () => {
    const verdicts = [teamHandle, undefined, null, {} as IDBDatabase].map((value) => store.isServerDatabase(value));

    expect(verdicts).toEqual([true, false, false, false]);
  });

  it('posts op and args to the store endpoint and returns the result field', async () => {
    const fake = route(() => ok(true));

    expect(await store.hasChats(teamHandle)).toBe(true);
    expect(received).toEqual([{ op: 'hasChats', args: {} }]);

    const [target, init] = fake.mock.calls[0];

    expect(target).toBe('/api/store');
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin' });
  });

  it('throws a StoreRequestError with the server message, status and body', async () => {
    route(() => ({ status: 403, body: { error: 'Viewers cannot delete', role: 'viewer' } }));

    const failure = await store.callStore('deleteChat', { id: 'x1' }).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(store.StoreRequestError);
    expect(failure).toMatchObject({ message: 'Viewers cannot delete', status: 403, details: { role: 'viewer' } });
  });

  it('uses a generic message when the error reply is not JSON', async () => {
    vi.stubGlobal('fetch', async () => new Response('upstream timed out', { status: 504 }));

    await expect(store.callStore('hasChats')).rejects.toThrow('Project storage request failed (504)');
  });

  it('asks for the lite listing only on request', async () => {
    route(() => ok([]));

    await store.getAllChatRecords(teamHandle);
    await store.getAllChatRecords(teamHandle, { lite: true });

    expect(received.map((request) => request.args.lite)).toEqual([false, true]);
  });

  it('remembers the revision and access of a project it loads', async () => {
    route(({ args }) => ok({ id: `team-${args.key}`, messages: [], timestamp: 'now', revision: 11, access: 'edit' }));

    const loaded = await store.getMessagesById(teamHandle, 'z3');

    expect(loaded.id).toBe('team-z3');
    expect(collab.baseRevision('team-z3')).toBe(11);
    collab.showAccessFor('team-z3');
    expect(collab.projectAccess.get()).toEqual({ chatId: 'team-z3', access: 'edit' });
    expect(received[0]).toEqual({ op: 'getChat', args: { by: 'id', key: 'z3' } });
  });

  it('gives undefined for a missing project after trying the url index and then the id', async () => {
    route(() => ok(null));

    expect(await store.getMessages(teamHandle, 'absent')).toBeUndefined();
    expect(received.map((request) => request.args.by)).toEqual(['urlId', 'id']);
  });

  it('makes whoever creates a project its owner, at revision zero', async () => {
    route(() => ok({ id: 'fresh-3', urlId: 'bakery' }));

    expect(await store.createChatWithNextId(teamHandle, [], 'bakery')).toEqual({ id: 'fresh-3', urlId: 'bakery' });
    collab.showAccessFor('fresh-3');
    expect(collab.projectAccess.get()).toEqual({ chatId: 'fresh-3', access: 'owner' });
    expect(collab.baseRevision('fresh-3')).toBe(0);
  });

  it('checks the timestamp before any request goes out', async () => {
    route(() => ok(null));

    await expect(store.setMessages(teamHandle, '1', [], undefined, undefined, 'not a date')).rejects.toThrow(
      /Invalid timestamp/,
    );
    expect(received).toHaveLength(0);
  });

  it('sends the last known revision with a save and records the new one', async () => {
    route(({ op }) => (op === 'createChat' ? ok({ id: 'r-8' }) : ok({ revision: 5 })));

    await store.createChatWithNextId(teamHandle, []);
    await store.setMessages(teamHandle, 'r-8', turns('first'));

    expect(received[1]).toMatchObject({ op: 'setMessages', args: { id: 'r-8', baseRevision: 0, force: false } });
    expect(collab.baseRevision('r-8')).toBe(5);
  });

  it('opens a conflict prompt on 409, and "keep mine" forces the same save through', async () => {
    const replies: Answer[] = [
      { status: 409, body: { error: 'stale', conflict: true, updatedBy: 'Rana', updatedAt: '2026-03-04' } },
      ok({ revision: 12 }),
    ];

    route(() => replies.shift() ?? ok(null));

    await expect(store.setMessages(teamHandle, 'k-1', [])).rejects.toBeInstanceOf(store.StoreRequestError);

    const prompt = collab.saveConflict.get();

    expect(prompt).toMatchObject({ chatId: 'k-1', updatedBy: 'Rana', updatedAt: '2026-03-04' });

    await prompt?.keepMine();

    expect(received[1].args.force).toBe(true);
    expect(collab.saveConflict.get()).toBeNull();
    expect(collab.baseRevision('k-1')).toBe(12);
  });

  it('fills in a default author and a null time when the conflict reply leaves them out', async () => {
    route(() => ({ status: 409, body: { error: 'stale', conflict: true } }));

    await expect(store.setMessages(teamHandle, 'k-2', [])).rejects.toThrow('stale');
    expect(collab.saveConflict.get()).toMatchObject({ chatId: 'k-2', updatedBy: 'A teammate', updatedAt: null });
  });

  it('opens no conflict prompt for other failures', async () => {
    route(() => ({ status: 500, body: { error: 'database offline' } }));

    await expect(store.setMessages(teamHandle, 'k-3', [])).rejects.toThrow('database offline');
    expect(collab.saveConflict.get()).toBeNull();
  });

  it('restores the latest archived checkpoint that appears in the transcript', async () => {
    route(({ op, args }) => (op === 'listArchivedSnapshotIds' ? ok(['s1', 's2']) : ok(checkpoint(args.messageId))));

    expect(await store.getArchivedSnapshot(teamHandle, 'proj', turns('s1', 's2', 's3'))).toEqual(checkpoint('s2'));
    expect(received[1]).toEqual({ op: 'getArchivedSnapshot', args: { chatId: 'proj', messageId: 's2' } });
  });

  it('does not fetch a checkpoint when none of the archived ones is in the transcript', async () => {
    route(() => ok([]));

    expect(await store.getArchivedSnapshot(teamHandle, 'proj', turns('lonely'))).toBeUndefined();
    expect(received).toHaveLength(1);
  });

  it('turns a null latest checkpoint into undefined', async () => {
    route(() => ok(null));

    expect(await store.getSnapshot(teamHandle, 'proj')).toBeUndefined();
  });

  it('sends checkpoint writes and deletions to their own operations', async () => {
    route(() => ok(null));

    await store.setSnapshot(teamHandle, 'proj', checkpoint('w'));
    await store.deleteById(teamHandle, 'proj');

    expect(received.map((request) => request.op)).toEqual(['setSnapshot', 'deleteChat']);
    expect(received[1].args).toEqual({ id: 'proj' });
  });
});
