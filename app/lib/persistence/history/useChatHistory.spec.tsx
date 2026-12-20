/*
 * The chat-history hook inside a simulated app: saved chats kept in a map
 * keyed by route key, a router whose path and query each case moves by hand,
 * and spies standing in for storage, the workbench, the container, toasts
 * and downloads.
 */
import * as rtl from '@testing-library/react';
import type * as Ai from 'ai';
import { vi, it, expect, describe, afterEach, beforeEach } from 'vitest';
import * as snap from './chat-snapshot';
import * as hist from './useChatHistory';
import { OLD_NAME } from '~/lib/common/old-name';
import type * as persisted from '~/lib/persistence/storage/types';
import * as collab from '~/lib/stores/collab';

type Turn = Ai.UIMessage;
type SavedChat = hist.ChatHistoryItem;
type NewRecord = { id: string; urlId?: string };

const env = vi.hoisted(() => {
  const handle = { kind: 'simulated-store' };
  const queries = new Map<string, URLSearchParams>();

  const route = { id: undefined as string | undefined, query: '' };

  const paramsFor = (raw: string) => {
    const known = queries.get(raw) ?? new URLSearchParams(raw);
    queries.set(raw, known);

    return known;
  };

  const go = vi.fn();

  return {
    handle,
    route,
    queries,
    saved: new Map<string, hist.ChatHistoryItem>(),
    checkpoints: new Map<string, persisted.Snapshot>(),
    files: {} as Record<string, unknown>,
    artifact: undefined as { id: string; title: string } | undefined,
    generation: { get: () => 0, set: (_n: number) => undefined } as { get(): number; set(n: number): void },
    go,
    notify: { error: vi.fn(), success: vi.fn() },
    saveFile: vi.fn(),
    mount: vi.fn(async (_tree: unknown) => undefined),
    rm: vi.fn(async (_path: string, _options?: unknown) => undefined),
    get container() {
      return { workdir: '/home/project', mount: this.mount, fs: { rm: this.rm } };
    },
    putFiles: vi.fn(),
    reset: vi.fn(async (_stillCurrent: () => boolean) => undefined as void),
    drainQueue: vi.fn(async () => undefined),

    routerModule: {
      useNavigate: () => go,
      useParams: () => ({ id: route.id }),
      useSearchParams: () => [paramsFor(route.query), () => undefined],
    },

    db: {
      openDatabase: vi.fn(async (): Promise<unknown> => handle),
      createChatWithNextId: vi.fn(async (..._a: unknown[]): Promise<{ id: string; urlId?: string }> => ({
        id: 'rec-new',
      })),
      setMessages: vi.fn(async (..._a: unknown[]) => undefined as void),
      setSnapshot: vi.fn(async (..._a: unknown[]) => undefined as void),
      duplicateChat: vi.fn(async (..._a: unknown[]) => 'rec-dup'),
      createChatFromMessages: vi.fn(async (..._a: unknown[]) => 'rec-imp'),
      getArchivedSnapshot: vi.fn(async (..._a: unknown[]): Promise<persisted.Snapshot | undefined> => undefined),
      getMessagesById: vi.fn(async (..._a: unknown[]): Promise<hist.ChatHistoryItem | undefined> => undefined),
      getMessagesByIdRaw: vi.fn(async (..._a: unknown[]): Promise<hist.ChatHistoryItem | undefined> => undefined),
      getMessagesByUrlIdRaw: vi.fn(async (..._a: unknown[]): Promise<hist.ChatHistoryItem | undefined> => undefined),
    },

    cache: {
      getCachedMessages: vi.fn(async (_d: unknown, _k: string): Promise<hist.ChatHistoryItem | undefined> => undefined),
      getCachedSnapshot: vi.fn(async (_d: unknown, _k: string): Promise<persisted.Snapshot | undefined> => undefined),
      invalidateChatCache: vi.fn((_key: string) => undefined),
    },
  };
});

vi.mock('~/lib/persistence/storage/db', () => env.db);
vi.mock('./chatCache', () => env.cache);
vi.mock('react-router', () => env.routerModule);
vi.mock('react-toastify', () => ({ toast: env.notify }));
vi.mock('~/utils/downloadBlob', () => ({ downloadBlob: env.saveFile }));
vi.mock('~/lib/project-runtime', () => ({ projectRuntime: Promise.resolve(env.container) }));

// The real workbench needs Vite's hot-reload context, so it is replaced by the parts the hook touches.
vi.mock('~/lib/stores/workspace/workbench', async () => {
  const nano = await import('nanostores');
  const generation = nano.atom(0);
  env.generation = generation;

  const workbenchStore = {
    projectGeneration: generation,
    resetWorkbench: env.reset,
    waitForExecutionQueue: env.drainQueue,
    files: { get: () => env.files, set: env.putFiles },
  };

  Object.defineProperty(workbenchStore, 'firstArtifact', { get: () => env.artifact });

  return { workbenchStore };
});

/* ------------------------------------------------------------------------ */

function line(id: string, role: Turn['role'], words: string, more: Partial<Turn> = {}): Turn {
  return { id, role, parts: [{ type: 'text', text: words }], ...more } as Turn;
}

const marked = (id: string, role: Turn['role'], words: string, flag: 'hidden' | 'no-store') =>
  line(id, role, words, { metadata: { flags: [flag] } } as Partial<Turn>);

function record(id: string, urlId: string, messages?: Turn[], more: Partial<SavedChat> = {}): SavedChat {
  const defaultTurns = [line(`${urlId}/q`, 'user', 'prune the apple trees'), line(`${urlId}/a`, 'assistant', 'pruned')];

  return {
    id,
    urlId,
    description: `Project ${urlId}`,
    timestamp: '2025-09-10T11:12:13.000Z',
    messages: messages ?? defaultTurns,
    ...more,
  };
}

const file = (content: string, isBinary = false) => ({ type: 'file' as const, content, isBinary });

type HookApi = ReturnType<typeof hist.useChatHistory>;

interface Harness {
  current(): HookApi;
  goTo(id: string | undefined, query?: string): void;
  unmount(): void;
}

/** Renders the hook at /chat/<id>?<query>, or at / when `id` is undefined. */
function open(id: string | undefined, query = '', options?: { loadHistory?: boolean }): Harness {
  Object.assign(env.route, { id, query });

  const rendered = rtl.renderHook(() => hist.useChatHistory(options));

  return {
    current: () => rendered.result.current,
    goTo(nextId, nextQuery = '') {
      Object.assign(env.route, { id: nextId, query: nextQuery });
      rendered.rerender();
    },
    unmount: rendered.unmount,
  };
}

const settled = (h: Harness) => rtl.waitFor(() => expect(h.current().ready).toBe(true));
const visibleIds = (h: Harness) => h.current().initialMessages.map((entry) => entry.id);
const archivedIds = (h: Harness) => h.current().archivedMessages.map((entry) => entry.id);
const firstVisible = (h: Harness) => visibleIds(h)[0];
const muteConsole = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);
const callOrder = (spy: { mock: { invocationCallOrder: number[] } }, n = 0) => spy.mock.invocationCallOrder[n];

/** Runs `work` inside act and waits for it. */
const inAct = (work: () => Promise<unknown>) => rtl.act(async () => void (await work()));

function resetWorld() {
  vi.clearAllMocks();
  env.queries.clear();
  env.saved.clear();
  env.checkpoints.clear();
  env.files = {};
  env.artifact = undefined;

  for (const entry of [record('rec-a', 'orchard'), record('rec-b', 'pantry'), record('rec-new', 'rec-new')]) {
    env.saved.set(entry.urlId ?? entry.id, entry);
  }

  env.cache.getCachedMessages.mockImplementation(async (_d, key) => env.saved.get(key));
  env.cache.getCachedSnapshot.mockImplementation(async (_d, key) => env.checkpoints.get(key));
  env.go.mockImplementation(
    (to: string, how?: { replace?: boolean }) => how?.replace && window.history.replaceState(null, '', to),
  );
  window.history.replaceState(null, '', '/');

  for (const shared of [hist.chatId, hist.description, hist.chatMetadata] as const) {
    shared.set(undefined);
  }
}

beforeEach(resetWorld);

function undoTimersAndSpies() {
  vi.useRealTimers();
  return vi.restoreAllMocks();
}

afterEach(undoTimersAndSpies);

/* ------------------------------------------------------------------------ */

describe('getChatHistoryTitle', () => {
  it('uses the description when it has any non-blank text', () => {
    expect(hist.getChatHistoryTitle({ description: 'Orchard log', messages: [line('u', 'user', 'not this')] })).toBe(
      'Orchard log',
    );
  });

  it('otherwise takes the first visible prompt without model/provider markers or runs of whitespace', () => {
    const messages = [
      marked('h', 'user', 'hidden primer', 'hidden'),
      line('a', 'assistant', 'hello'),
      line('u', 'user', '[Model: tiny-2]\n\n[Provider: Nimbus]\n\nHarvest    tracker\n  for pears'),
    ];

    expect(hist.getChatHistoryTitle({ description: '  \n', messages })).toBe('Harvest tracker for pears');
  });

  it('cuts a long prompt to 100 characters', () => {
    const title = hist.getChatHistoryTitle({ messages: [line('u', 'user', 'pear '.repeat(60))] });

    expect(title).toHaveLength(100);
  });

  it.each([
    ['assistant messages only', [line('a', 'assistant', 'hi there')]],
    ['a whitespace prompt', [line('u', 'user', ' \t\n ')]],
    ['hidden prompts only', [marked('h', 'user', 'primer', 'hidden')]],
    ['no messages', [] as Turn[]],
  ])('falls back to "Untitled chat" for %s', (_case, messages) => {
    expect(hist.getChatHistoryTitle({ messages })).toBe('Untitled chat');
  });
});

describe('opening a saved chat', () => {
  it('shows its messages, resets the workbench once and publishes id, title and metadata', async () => {
    env.saved.set(
      'orchard',
      record('rec-a', 'orchard', undefined, { metadata: { gitUrl: 'https://code.invalid/orchard' } }),
    );

    const h = open('orchard');

    expect(h.current().openingSavedChat).toBe(true);
    await settled(h);

    expect(h.current().openingSavedChat).toBe(false);
    expect(visibleIds(h)).toEqual(['orchard/q', 'orchard/a']);
    expect(archivedIds(h)).toHaveLength(0);
    expect(h.current().chatChanged).toBe(true);
    expect(hist.chatId.get()).toBe('rec-a');
    expect(hist.description.get()).toBe('Project orchard');
    expect(hist.chatMetadata.get()).toEqual({ gitUrl: 'https://code.invalid/orchard' });
    expect(env.reset).toHaveBeenCalledOnce();
  });

  it('fetches the checkpoint by record id, not by the route key', async () => {
    const h = open('orchard');
    await settled(h);

    expect(env.cache.getCachedSnapshot.mock.calls).toEqual([[env.handle, 'rec-a']]);
  });

  it('reads storage directly, bypassing the cache, for by=record routes', async () => {
    env.db.getMessagesById.mockResolvedValueOnce(
      record('orchard', 'other-url', [line('solo', 'user', 'straight from storage')]),
    );

    const h = open('orchard', 'by=record');
    await settled(h);

    expect(env.db.getMessagesById).toHaveBeenCalledWith(env.handle, 'orchard');
    expect(env.cache.getCachedMessages).not.toHaveBeenCalled();
    expect(visibleIds(h)).toEqual(['solo']);
  });

  it.each([
    ['is missing', undefined],
    ['is empty', record('rec-0', 'hollow', [])],
  ])('returns home when the chat %s', async (_case, found) => {
    env.cache.getCachedMessages.mockResolvedValueOnce(found);

    const h = open('hollow');
    await settled(h);

    expect(env.go).toHaveBeenCalledWith('/', { replace: true });
    expect(visibleIds(h)).toEqual([]);
  });

  it('on a failed load shows the reason, empties the workbench and leaves an empty chat', async () => {
    const h = open('orchard');
    await settled(h);

    muteConsole();
    env.cache.getCachedMessages.mockRejectedValueOnce(new Error('index broken'));
    h.goTo('pantry');

    await rtl.waitFor(() => expect(env.notify.error).toHaveBeenCalledWith('Failed to load chat: index broken'));
    await settled(h);

    expect(env.reset).toHaveBeenCalledTimes(2);
    expect(visibleIds(h)).toEqual([]);
    expect(h.current().chatChanged).toBe(true);
    expect([hist.chatId.get(), hist.description.get(), hist.chatMetadata.get()]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('after the reset mounts the saved files, archives the history and offers to start the project', async () => {
    const pkgJson = JSON.stringify({ scripts: { start: 'node index.js' } });
    const files = { '/home/project/package.json': file(pkgJson), '/home/project/img/dot.raw': file('BwgJ', true) };

    env.checkpoints.set('rec-a', { chatIndex: 'orchard/a', files } as persisted.Snapshot);

    const h = open('orchard');
    await settled(h);

    expect(env.mount).toHaveBeenCalledOnce();
    expect(env.mount.mock.calls[0][0]).toEqual({
      'package.json': { file: { contents: pkgJson } },
      img: { directory: { 'dot.raw': { file: { contents: Uint8Array.of(7, 8, 9) } } } },
    });
    expect(callOrder(env.reset)).toBeLessThan(callOrder(env.mount));
    expect(env.putFiles).toHaveBeenCalledWith(files);
    expect(h.current().restoredProject).toMatchObject({
      startCommand: 'npm run start',
      setupCommand: expect.stringMatching(/^npm install/),
    });
    expect(archivedIds(h)).toEqual(['orchard/q', 'orchard/a']);
    expect(h.current().initialMessages.at(-1)?.parts).toEqual([{ type: 'text', text: snap.RESTORED_NOTICE_TEXT }]);
  });

  it('opens a project from before the rename under today’s file names, and clears the old ones', async () => {
    const old = `${OLD_NAME}.md`;

    env.checkpoints.set('rec-a', {
      chatIndex: 'orchard/a',
      files: { [`/home/project/${old}`]: file('# Orchard') },
    } as persisted.Snapshot);

    await settled(open('orchard'));

    expect(env.mount).toHaveBeenLastCalledWith({ 'devr.md': { file: { contents: '# Orchard' } } });
    expect(env.putFiles).toHaveBeenLastCalledWith({ '/home/project/devr.md': file('# Orchard') });
    expect(env.rm).toHaveBeenCalledWith(old, { force: true });
  });

  it('shows a viewer of a shared sandbox the saved files without writing to it, starting it or saving', async () => {
    const files = { '/home/project/package.json': file(JSON.stringify({ scripts: { start: 'node index.js' } })) };
    env.checkpoints.set('rec-a', { chatIndex: 'orchard/a', files } as persisted.Snapshot);
    collab.rememberAccess({ chatId: 'rec-a', access: 'view' });
    collab.sharedSandbox.set(true);

    try {
      const h = open('orchard');
      await settled(h);

      expect(env.putFiles).toHaveBeenCalledWith(files);
      expect(env.mount).not.toHaveBeenCalled();
      expect(env.rm).not.toHaveBeenCalled();
      expect(h.current().restoredProject).toBeUndefined();

      await inAct(() => h.current().storeMessageHistory([line('next', 'user', 'add plums')]));
      expect(env.db.setMessages).not.toHaveBeenCalled();
      expect(env.db.setSnapshot).not.toHaveBeenCalled();
    } finally {
      collab.sharedSandbox.set(false);
      collab.rememberAccess({ chatId: 'rec-a', access: 'owner' });
    }
  });

  it('never removes old-name files from a shared sandbox for a viewer', async () => {
    env.checkpoints.set('rec-a', {
      chatIndex: 'orchard/a',
      files: { [`/home/project/${OLD_NAME}.md`]: file('# Orchard') },
    } as persisted.Snapshot);
    collab.rememberAccess({ chatId: 'rec-a', access: 'view' });
    collab.sharedSandbox.set(true);

    try {
      await settled(open('orchard'));
      expect(env.putFiles).toHaveBeenLastCalledWith({ '/home/project/devr.md': file('# Orchard') });
      expect(env.mount).not.toHaveBeenCalled();
      expect(env.rm).not.toHaveBeenCalled();
    } finally {
      collab.sharedSandbox.set(false);
      collab.rememberAccess({ chatId: 'rec-a', access: 'owner' });
    }
  });

  it('sets the chat id before mounting files, because the sandbox waits for it', async () => {
    env.checkpoints.set('rec-a', {
      chatIndex: 'orchard/a',
      files: { '/home/project/x.txt': file('x') },
    } as persisted.Snapshot);

    const seen: Array<string | undefined> = [];
    env.mount.mockImplementationOnce(async () => void seen.push(hist.chatId.get()));

    const h = open('orchard');
    await settled(h);

    expect(seen).toEqual(['rec-a']);
  });

  it('mounts nothing and offers no commands when every snapshot entry is empty', async () => {
    env.checkpoints.set('rec-a', {
      chatIndex: 'orchard/a',
      files: { '/home/project/removed': undefined },
    } as persisted.Snapshot);

    const h = open('orchard');
    await settled(h);

    expect(env.mount).not.toHaveBeenCalled();
    expect(h.current().restoredProject).toBeUndefined();
  });

  it('bumps the project generation each time the chat id changes', () => {
    const start = env.generation.get();

    hist.chatId.set('rec-x');
    hist.chatId.set('rec-y');
    hist.chatId.set('rec-z');

    expect(env.generation.get() - start).toBe(3);
  });
});

describe('moving between chats', () => {
  it('opening a different chat resets the workbench and reports a change', async () => {
    const h = open('orchard');
    await settled(h);

    h.goTo('pantry');

    await rtl.waitFor(() => expect(firstVisible(h)).toBe('pantry/q'));
    expect(env.reset).toHaveBeenCalledTimes(2);
    expect(h.current().chatChanged).toBe(true);
    expect(hist.chatId.get()).toBe('rec-b');
  });

  it('a query-only change keeps the workbench and withdraws the restore offer', async () => {
    const files = { '/home/project/package.json': file('{"scripts":{"dev":"vite"}}') };
    env.checkpoints.set('rec-a', { chatIndex: 'orchard/a', files } as persisted.Snapshot);

    const h = open('orchard');
    await settled(h);
    expect(h.current().restoredProject).toBeDefined();

    h.goTo('orchard', 'prompt=add%20a%20cider%20press');

    await rtl.waitFor(() => expect(h.current().restoredProject).toBeUndefined());
    expect(env.reset).toHaveBeenCalledOnce();
    expect(env.mount).toHaveBeenCalledOnce();
    expect(h.current().chatChanged).toBe(false);
  });

  it('going home resets once, and query changes at home do not reset again', async () => {
    const h = open('orchard');
    await settled(h);

    h.goTo(undefined);
    await rtl.waitFor(() => expect(h.current().chatChanged).toBe(true));
    await settled(h);

    expect(env.reset).toHaveBeenCalledTimes(2);
    expect(visibleIds(h)).toEqual([]);
    expect(hist.chatId.get()).toBeUndefined();

    h.goTo(undefined, 'prompt=cider');
    await rtl.waitFor(() => expect(h.current().chatChanged).toBe(false));
    await settled(h);

    expect(env.reset).toHaveBeenCalledTimes(2);
  });

  it('starting on the home page touches nothing', async () => {
    const h = open(undefined);
    await settled(h);

    expect(env.reset).not.toHaveBeenCalled();
    expect(h.current().chatChanged).toBe(false);
    expect(h.current().openingSavedChat).toBe(false);
  });

  it('still empties the workbench at home when the switch before it was overtaken', async () => {
    const h = open('orchard');
    await settled(h);

    const gate = Promise.withResolvers<void>();
    const effective: string[] = [];

    env.reset
      .mockImplementationOnce(async (stillCurrent) => {
        await gate.promise;

        if (stillCurrent()) {
          effective.push('pantry');
        }
      })
      .mockImplementationOnce(async (stillCurrent) => {
        if (stillCurrent()) {
          effective.push('home');
        }
      });

    h.goTo('pantry');
    await rtl.waitFor(() => expect(env.reset).toHaveBeenCalledTimes(2));
    h.goTo(undefined);
    gate.resolve();

    await rtl.waitFor(() => expect(env.reset).toHaveBeenCalledTimes(3));
    await settled(h);

    expect(effective).toEqual(['home']);
    expect(visibleIds(h)).toEqual([]);
  });

  it('skips the reset of a chat that was left while that reset was still queued', async () => {
    const slowReset = Promise.withResolvers<void>();
    env.reset.mockImplementationOnce(() => slowReset.promise);

    const h = open('orchard');
    await rtl.waitFor(() => expect(env.reset).toHaveBeenCalledOnce());

    h.goTo('pantry');
    await rtl.waitFor(() => expect(env.cache.getCachedSnapshot).toHaveBeenCalledWith(env.handle, 'rec-b'));
    h.goTo('rec-new');
    await rtl.waitFor(() => expect(env.cache.getCachedSnapshot).toHaveBeenCalledWith(env.handle, 'rec-new'));

    await inAct(async () => slowReset.resolve());
    await settled(h);

    expect(env.reset).toHaveBeenCalledTimes(2);
    expect(firstVisible(h)).toBe('rec-new/q');
    expect(hist.chatId.get()).toBe('rec-new');
  });

  it('a loadHistory:false user alongside the main one neither loads nor resets', async () => {
    env.route.id = 'orchard';

    const both = rtl.renderHook(() => ({
      main: hist.useChatHistory(),
      side: hist.useChatHistory({ loadHistory: false }),
    }));

    await rtl.waitFor(() => expect(both.result.current.main.ready).toBe(true));
    expect(both.result.current.side.ready).toBe(true);
    expect(both.result.current.side.initialMessages).toEqual([]);
    expect(env.cache.getCachedMessages).toHaveBeenCalledOnce();
    expect(env.reset).toHaveBeenCalledOnce();
  });
});

describe('rewinding with ?rewindTo', () => {
  const steps = ['ask-1', 'ans-1', 'ask-2', 'ans-2', 'ask-3'];
  const longChat = steps.map((id) => line(id, id.startsWith('ask') ? 'user' : 'assistant', `body ${id}`));

  it.each(steps.map((target, index) => [target, index] as const))(
    'to %s shows the chat up to that message',
    async (target, index) => {
      env.saved.set('orchard', record('rec-a', 'orchard', longChat));

      const h = open('orchard', `rewindTo=${target}`);
      await settled(h);

      expect(h.current().initialMessages).toEqual(longChat.slice(0, index + 1));
    },
  );

  it('to an id that is not in the chat shows all of it', async () => {
    env.saved.set('orchard', record('rec-a', 'orchard', longChat));

    const h = open('orchard', 'rewindTo=nowhere');
    await settled(h);

    expect(h.current().initialMessages).toEqual(longChat);
  });

  it('empties the files and then mounts the checkpoint archived for that point', async () => {
    env.saved.set('orchard', record('rec-a', 'orchard', longChat));
    env.checkpoints.set('rec-a', { chatIndex: 'ask-3', files: {} });
    env.db.getArchivedSnapshot.mockResolvedValueOnce({
      chatIndex: 'ans-1',
      files: { '/home/project/rows.txt': file('three rows') },
    });

    const h = open('orchard');
    await settled(h);

    h.goTo('orchard', 'rewindTo=ans-1');

    await rtl.waitFor(() => expect(archivedIds(h)).toEqual(['ask-1', 'ans-1']));
    expect(env.db.getArchivedSnapshot).toHaveBeenCalledWith(env.handle, 'rec-a', longChat.slice(0, 2));
    expect(h.current().chatChanged).toBe(true);
    expect(env.reset).toHaveBeenCalledTimes(2);
    expect(env.mount).toHaveBeenLastCalledWith({ 'rows.txt': { file: { contents: 'three rows' } } });
    expect(callOrder(env.reset, 1)).toBeLessThan(callOrder(env.mount));
  });
});

describe('first saves of a brand-new chat', () => {
  const reply = (words: string, id = 'rep') => [line(id, 'assistant', words)];

  it('creates the record while streaming, but snapshots and navigates only on the final save', async () => {
    const h = open(undefined);
    await settled(h);

    await inAct(() => h.current().storeMessageHistory(reply('drafting'), true));

    expect(env.db.createChatWithNextId.mock.calls).toEqual([
      [env.handle, reply('drafting'), undefined, 'Untitled chat', undefined, false],
    ]);
    expect(hist.chatId.get()).toBe('rec-new');
    expect(env.db.setSnapshot).not.toHaveBeenCalled();
    expect(env.go).not.toHaveBeenCalled();

    await inAct(() => h.current().storeMessageHistory(reply('finished', 'rep-last')));

    expect(env.drainQueue).toHaveBeenCalled();
    expect(env.db.setSnapshot).toHaveBeenCalledWith(env.handle, 'rec-new', {
      chatIndex: 'rep-last',
      files: {},
      summary: undefined,
    });
    expect(Math.max(...env.cache.invalidateChatCache.mock.invocationCallOrder)).toBeGreaterThan(
      callOrder(env.db.setSnapshot),
    );
    expect(env.go).toHaveBeenCalledWith('/chat/rec-new', { replace: true });
  });

  it('never routes back to a newly saved chat after leaving during its snapshot write', async () => {
    const h = open(undefined);
    await settled(h);

    const hold = Promise.withResolvers<void>();
    env.db.setSnapshot.mockImplementationOnce(() => hold.promise);

    const save = h.current().storeMessageHistory(reply('ready'));
    await rtl.waitFor(() => expect(env.db.setSnapshot).toHaveBeenCalledOnce());
    h.goTo('pantry');
    await rtl.waitFor(() => expect(firstVisible(h)).toBe('pantry/q'));
    await inAct(async () => {
      hold.resolve();
      await save;
    });
    expect(env.go).not.toHaveBeenCalledWith('/chat/rec-new', { replace: true });
    expect(firstVisible(h)).toBe('pantry/q');
  });

  it('keeps the live chat on screen when the route catches up with it', async () => {
    const h = open(undefined);
    await settled(h);

    await inAct(() => h.current().storeMessageHistory(reply('ready')));
    expect(window.location.pathname).toBe('/chat/rec-new');

    h.goTo('rec-new');

    // ready stays true through the handoff, so wait for the load itself to go by.
    await rtl.waitFor(() => expect(env.cache.getCachedSnapshot).toHaveBeenCalledWith(env.handle, 'rec-new'));
    await inAct(() => new Promise((wake) => setTimeout(wake, 15)));
    await settled(h);

    expect(env.reset).not.toHaveBeenCalled();
    expect(h.current().chatChanged).toBe(false);
    expect(visibleIds(h)).toEqual([]);
  });

  it('survives a query change on / before its route exists and carries the query over', async () => {
    const h = open(undefined);
    await settled(h);

    await inAct(() => h.current().storeMessageHistory(reply('drafting'), true));

    window.history.replaceState(null, '', '/?view=code');
    h.goTo(undefined, 'view=code');
    await settled(h);

    expect(env.reset).not.toHaveBeenCalled();
    expect(h.current().chatChanged).toBe(false);

    await inAct(() => h.current().storeMessageHistory(reply('ready')));

    expect(env.go).toHaveBeenCalledWith('/chat/rec-new?view=code', { replace: true });
  });

  it('drops by=record from the new route and keeps the other query parts and the hash', async () => {
    const h = open(undefined);
    await settled(h);
    window.history.replaceState(null, '', '/?by=record&pane=3#tree');

    await inAct(() => h.current().storeMessageHistory(reply('ready')));

    expect(env.go).toHaveBeenCalledWith('/chat/rec-new?pane=3#tree', { replace: true });
  });

  it('uses the url id it was given, even through a save function captured before creation', async () => {
    env.db.createChatWithNextId.mockResolvedValueOnce({ id: 'rec-new', urlId: 'pear-log' });

    const h = open(undefined);
    await settled(h);

    const earlySave = h.current().storeMessageHistory;
    const prompt = [line('q', 'user', '[Model: tiny-2]\n\n[Provider: Nimbus]\n\nPear log')];

    await inAct(async () => {
      await earlySave(prompt, true);
      await earlySave(prompt);
    });

    expect(env.db.createChatWithNextId).toHaveBeenCalledOnce();
    expect(env.db.setMessages.mock.calls).toEqual([
      [env.handle, 'rec-new', prompt, 'pear-log', 'Pear log', undefined, undefined],
    ]);
    expect(env.go).toHaveBeenCalledWith('/chat/pear-log', { replace: true });
  });

  it('takes the title and url id from the first artifact', async () => {
    env.artifact = { id: 'pear-log', title: 'Pear Log' };

    const h = open(undefined);
    await settled(h);

    await inAct(() => h.current().storeMessageHistory(reply('scaffold'), true));

    expect(hist.description.get()).toBe('Pear Log');
    expect(env.db.createChatWithNextId).toHaveBeenCalledWith(
      env.handle,
      reply('scaffold'),
      'pear-log',
      'Pear Log',
      undefined,
      true,
    );
  });

  it('creates a single record when two saves race to create it', async () => {
    const creation = Promise.withResolvers<NewRecord>();
    env.db.createChatWithNextId.mockReturnValueOnce(creation.promise);

    const h = open(undefined);
    await settled(h);

    const save = h.current().storeMessageHistory;

    await inAct(async () => {
      const racing = Promise.all([save(reply('one'), true), save(reply('two'))]);
      creation.resolve({ id: 'rec-new' });
      await racing;
    });

    expect(env.db.createChatWithNextId).toHaveBeenCalledOnce();
    expect(env.go).toHaveBeenCalledWith('/chat/rec-new', { replace: true });
  });
});

describe('saving a chat that already exists', () => {
  it('writes the transcript under its id, url and title, then snapshots at the last message', async () => {
    env.files = { '/home/project/todo.md': { type: 'file', content: '- mulch' } };

    const h = open('orchard');
    await settled(h);

    const grown = [...h.current().initialMessages, line('next', 'user', 'add plums')];

    await inAct(() => h.current().storeMessageHistory(grown));

    expect(env.db.setMessages.mock.calls).toEqual([
      [env.handle, 'rec-a', grown, 'orchard', 'Project orchard', undefined, undefined],
    ]);
    expect(env.db.setSnapshot.mock.calls).toEqual([
      [env.handle, 'rec-a', { chatIndex: 'next', files: env.files, summary: undefined }],
    ]);
    expect(env.cache.invalidateChatCache.mock.calls.map(([key]) => key)).toEqual(
      expect.arrayContaining(['rec-a', 'orchard']),
    );
    expect(env.go).not.toHaveBeenCalled();
  });

  it('puts archived messages first and saves the chat summary with the snapshot', async () => {
    env.checkpoints.set('rec-a', { chatIndex: 'orchard/a', files: {} });

    const h = open('orchard');
    await settled(h);

    const withSummary = line('recap', 'assistant', 'ok', {
      parts: [
        { type: 'text', text: 'ok' },
        { type: 'data-chatSummary', data: { summary: 'planted six trees' } },
      ],
    } as Partial<Turn>);

    await inAct(() => h.current().storeMessageHistory([withSummary]));

    const written = env.db.setMessages.mock.calls[0][2] as Turn[];

    expect(written.map((entry) => entry.id)).toEqual(['orchard/q', 'orchard/a', 'recap']);
    expect(env.db.setSnapshot.mock.calls[0][2]).toMatchObject({ summary: 'planted six trees' });
  });

  it('never writes no-store messages and skips a save that has nothing left', async () => {
    const h = open('orchard');
    await settled(h);

    const transient = marked('tmp', 'assistant', 'transient', 'no-store');

    await inAct(() => h.current().storeMessageHistory([transient]));
    await inAct(() => h.current().storeMessageHistory([]));
    expect(env.db.setMessages).not.toHaveBeenCalled();

    await inAct(() => h.current().storeMessageHistory([line('keep', 'user', 'keep this'), transient]));

    expect((env.db.setMessages.mock.calls[0][2] as Turn[]).map((entry) => entry.id)).toEqual(['keep']);
  });

  it('thins a stream of saves into a few checkpoints and writes the final one at once', async () => {
    const h = open('orchard');
    await settled(h);

    vi.useFakeTimers();

    await inAct(async () => {
      const pending: Array<Promise<void>> = [];

      for (let tick = 0; tick < 35; tick++) {
        pending.push(h.current().storeMessageHistory([line('stream', 'assistant', `part ${tick}`)], true));
        await vi.advanceTimersByTimeAsync(90);
      }

      await h.current().storeMessageHistory([line('stream', 'assistant', 'whole')]);
      await Promise.all(pending);
      await vi.advanceTimersByTimeAsync(3000);
    });

    const writes = env.db.setMessages.mock.calls;

    expect(writes.length).toBeGreaterThanOrEqual(2);
    expect(writes.length).toBeLessThanOrEqual(10);
    expect(writes.at(-1)?.[2]).toEqual([line('stream', 'assistant', 'whole')]);
    expect(env.db.setSnapshot).toHaveBeenCalledOnce();
  });

  it('discards saves still waiting for a chat that was left', async () => {
    const h = open('orchard');
    await settled(h);

    const hold = Promise.withResolvers<void>();
    env.db.setMessages.mockImplementationOnce(() => hold.promise);

    const firstSave = h.current().storeMessageHistory([line('w1', 'assistant', 'one')]);
    await rtl.waitFor(() => expect(env.db.setMessages).toHaveBeenCalledOnce());

    const queued = ['w2', 'w3', 'w4'].map((id) => h.current().storeMessageHistory([line(id, 'assistant', id)]));

    h.goTo('pantry');

    await inAct(async () => {
      hold.resolve();
      await Promise.all([firstSave, ...queued]);
    });
    await rtl.waitFor(() => expect(firstVisible(h)).toBe('pantry/q'));

    expect(env.db.setMessages).toHaveBeenCalledOnce();
    expect(env.db.setSnapshot).not.toHaveBeenCalled();
  });

  it('ignores a save made through the callback of a route that was left', async () => {
    const h = open('orchard');
    await settled(h);

    const orchardSave = h.current().storeMessageHistory;

    h.goTo('pantry');
    await rtl.waitFor(() => expect(firstVisible(h)).toBe('pantry/q'));

    await inAct(() => orchardSave([line('late', 'assistant', 'arrived late')]));

    expect(env.db.setMessages).not.toHaveBeenCalled();
  });

  it('drops a waiting streaming checkpoint when the route changes', async () => {
    const h = open('orchard');
    await settled(h);

    const orchardSave = h.current().storeMessageHistory;
    const partial = [line('stream', 'assistant', 'halfway')];

    vi.useFakeTimers();

    await inAct(() => orchardSave(partial, true));

    const waiting = orchardSave(partial, true);

    h.goTo('pantry');

    await inAct(async () => {
      await waiting;
      await vi.advanceTimersByTimeAsync(3000);
    });

    expect(env.db.setMessages).toHaveBeenCalledOnce();
  });

  it('does nothing after the hook unmounts', async () => {
    const h = open('orchard');
    await settled(h);

    const save = h.current().storeMessageHistory;

    h.unmount();
    await save([line('ghost', 'assistant', 'after unmount')]);

    expect(env.db.setMessages).not.toHaveBeenCalled();
  });

  it('rejects and shows a toast when the snapshot write fails', async () => {
    env.db.setSnapshot.mockRejectedValueOnce(new Error('quota exceeded'));
    muteConsole();

    const h = open('orchard');
    await settled(h);

    await expect(h.current().storeMessageHistory([line('z', 'assistant', 'z')])).rejects.toThrow('quota exceeded');
    expect(env.notify.error).toHaveBeenCalledWith('Failed to save chat snapshot.');
  });
});

describe('duplicate, import and export', () => {
  it('duplicates a chat and navigates to the copy', async () => {
    const h = open('orchard');
    await settled(h);

    await inAct(() => h.current().duplicateCurrentChat('rec-a'));

    expect(env.db.duplicateChat).toHaveBeenCalledWith(env.handle, 'rec-a');
    expect(env.go).toHaveBeenCalledWith('/chat/rec-dup');
    expect(env.notify.success).toHaveBeenCalledOnce();
  });

  it('does nothing for a duplicate request with an empty id', async () => {
    const h = open(undefined, '', { loadHistory: false });
    await settled(h);

    await inAct(() => h.current().duplicateCurrentChat(''));

    expect(env.db.duplicateChat).not.toHaveBeenCalled();
  });

  it('reports a failed duplicate and stays put', async () => {
    env.db.duplicateChat.mockRejectedValueOnce(new Error('busy'));
    muteConsole();

    const h = open(undefined, '', { loadHistory: false });
    await settled(h);

    await inAct(() => h.current().duplicateCurrentChat('rec-a'));

    expect(env.notify.error).toHaveBeenCalledWith('Failed to duplicate chat');
    expect(env.go).not.toHaveBeenCalled();
  });

  it('imports messages as a new chat and opens it', async () => {
    const h = open(undefined);
    await settled(h);

    const imported = [line('i1', 'user', 'from an export file')];
    const origin = { gitUrl: 'https://code.invalid/pears' };

    await inAct(() => h.current().importChat('Pear log restored', imported, origin));

    expect(env.db.createChatFromMessages).toHaveBeenCalledWith(env.handle, 'Pear log restored', imported, origin);
    expect(env.go).toHaveBeenCalledWith('/chat/rec-imp');
    expect(env.notify.success).toHaveBeenCalledWith('Chat imported successfully');
  });

  it.each([
    [new Error('too many messages'), 'Failed to import chat: too many messages'],
    [{ reason: 'not an Error' }, 'Failed to import chat'],
  ])('explains a failed import (%o) as "%s"', async (thrown, shown) => {
    env.db.createChatFromMessages.mockRejectedValueOnce(thrown);

    const h = open(undefined);
    await settled(h);

    await inAct(() => h.current().importChat('Pear log restored', [line('i1', 'user', 'x')]));

    expect(env.notify.error.mock.calls).toEqual([[shown]]);
  });

  it('exports the open chat exactly as stored, as JSON', async () => {
    const stored = {
      ...record('rec-a', 'orchard'),
      messages: [{ id: 'v4', role: 'user', content: 'older layout' }],
    } as unknown as SavedChat;
    env.db.getMessagesByIdRaw.mockResolvedValueOnce(stored);

    const h = open('orchard');
    await settled(h);

    await inAct(() => h.current().exportChat());

    expect(env.db.getMessagesByIdRaw).toHaveBeenCalledWith(env.handle, 'rec-a');

    const [blob, filename] = env.saveFile.mock.calls[0] as [Blob, string];
    const backup = JSON.parse(await blob.text());

    expect(filename).toMatch(/^chat-.*\.json$/);
    expect(blob.type).toBe('application/json');
    expect(backup.messages).toEqual(stored.messages);
    expect(backup.description).toBe('Project orchard');
    expect(new Date(backup.exportDate).toISOString()).toBe(backup.exportDate);
  });

  it('exports markdown without hidden messages, named after a slug of the title', async () => {
    const turns = [marked('h', 'user', 'SECRET PRIMER TEXT', 'hidden'), line('q', 'user', 'Map the orchard rows')];
    env.db.getMessagesByIdRaw.mockResolvedValueOnce(
      record('rec-a', 'orchard', turns, { description: 'Orchard Map v3.1!' }),
    );

    const h = open(undefined, '', { loadHistory: false });
    await settled(h);

    await inAct(() => h.current().exportChat('rec-a', 'markdown'));

    const [blob, filename] = env.saveFile.mock.calls[0] as [Blob, string];
    const text = await blob.text();

    expect(filename).toBe('orchard-map-v3-1.md');
    expect(blob.type).toBe('text/markdown');
    expect(text).toContain('Orchard Map v3.1!');
    expect(text).toContain('Map the orchard rows');
    expect(text).not.toContain('SECRET PRIMER TEXT');
  });

  it('names an untitled markdown export after the product', async () => {
    env.db.getMessagesByIdRaw.mockResolvedValueOnce(
      record('rec-a', 'orchard', [line('q', 'user', 'hey')], { description: undefined }),
    );

    const h = open(undefined, '', { loadHistory: false });
    await settled(h);

    await inAct(() => h.current().exportChat('rec-a', 'markdown'));

    expect(env.saveFile.mock.calls[0][1]).toBe('devr-project.md');
  });

  it('with nothing loaded, looks the route key up as a url id and then as a record id', async () => {
    env.db.getMessagesByIdRaw.mockResolvedValueOnce(record('orchard', 'orchard'));

    const h = open('orchard', '', { loadHistory: false });
    await settled(h);

    await inAct(() => h.current().exportChat());

    expect(env.db.getMessagesByUrlIdRaw).toHaveBeenCalledWith(env.handle, 'orchard');
    expect(env.db.getMessagesByIdRaw).toHaveBeenCalledWith(env.handle, 'orchard');
    expect(env.saveFile).toHaveBeenCalledOnce();
  });

  it('downloads nothing when there is no chat to export', async () => {
    const h = open(undefined, '', { loadHistory: false });
    await settled(h);

    await inAct(() => h.current().exportChat());
    await inAct(() => h.current().exportChat('rec-unknown'));

    expect(env.saveFile).not.toHaveBeenCalled();
  });
});

describe('without a storage handle', () => {
  it('is ready immediately, warns once, and every action is a no-op', async () => {
    vi.resetModules();
    env.db.openDatabase.mockResolvedValueOnce(undefined);

    const fresh = await import('./useChatHistory');

    env.route.id = 'orchard';

    const rendered = rtl.renderHook(() => fresh.useChatHistory());
    const api = () => rendered.result.current;

    await rtl.waitFor(() => expect(api().ready).toBe(true));
    expect(fresh.db).toBeUndefined();
    expect(env.notify.error).toHaveBeenCalledWith('Chat persistence is unavailable');
    expect(env.cache.getCachedMessages).not.toHaveBeenCalled();

    await inAct(() => api().storeMessageHistory([line('n', 'assistant', 'n')]));
    await inAct(() => api().importChat('n', []));
    await inAct(() => api().duplicateCurrentChat('rec-a'));
    await inAct(() => api().exportChat('rec-a'));

    const untouched = [env.db.setMessages, env.db.createChatFromMessages, env.db.duplicateChat, env.saveFile];

    expect(untouched.map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0, 0]);
  });
});
