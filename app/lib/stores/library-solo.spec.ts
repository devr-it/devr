import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryItem } from '~/lib/team/library';

/*
 * The composer's Hub state in solo mode: built-ins from the server, the
 * person's own items from IndexedDB, picks per chat in localStorage, and the
 * soloLibrary field of the chat request. Fresh modules per test (the store
 * remembers what it loaded).
 */

const builtInSkill: LibraryItem = {
  id: 'builtin:skill.security',
  kind: 'skill',
  name: 'Security baseline',
  description: 'Secure defaults.',
  icon: '',
  instructions: 'Server text.',
  tags: [],
  tokens: null,
  visibility: 'team',
  isDefault: false,
  builtIn: true,
  createdBy: null,
  createdById: null,
  updatedAt: '',
  canEdit: false,
};

async function freshStore(solo = true) {
  vi.resetModules();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json(solo ? { items: [builtInSkill], isAdmin: false, solo: true } : { items: [], isAdmin: true }),
    ),
  );

  const store = await import('./library');
  const persistence = await import('~/lib/persistence/storage/solo-library');
  persistence.resetSoloLibraryForTests();

  return { store, persistence };
}

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('library store in solo mode', () => {
  it('lists own items before built-ins and sends them with the chat request', async () => {
    const { store, persistence } = await freshStore();

    const own = await persistence.createSoloItem({
      kind: 'skill',
      name: 'Release notes',
      instructions: 'Group changes by type, newest first.',
    });

    await store.loadLibrary('chat-1');

    expect(store.librarySolo.get()).toBe(true);
    expect(store.libraryItems.get()?.map((item) => item.id)).toEqual([own.id, builtInSkill.id]);

    await store.saveProjectSelection('chat-1', { designId: null, skillIds: [own.id] });
    store.summon({ id: builtInSkill.id, kind: 'skill' });

    const fields = store.libraryForRequest(false);
    expect(fields.library).toBeUndefined();
    expect(fields.soloLibrary).toEqual({
      design: null,
      skills: [
        {
          id: own.id,
          name: 'Release notes',
          description: '',
          tags: [],
          instructions: 'Group changes by type, newest first.',
        },
        { id: builtInSkill.id },
      ],
      picked: [own.id, builtInSkill.id],
    });

    // The summon was for one message.
    expect((store.libraryForRequest(false).soloLibrary as { picked: string[] }).picked).toEqual([own.id]);
  });

  it('keeps the picks per chat in this browser', async () => {
    const { store } = await freshStore();

    await store.loadLibrary('chat-a');
    await store.saveProjectSelection('chat-a', { designId: 'builtin:design.x', skillIds: ['s1'] });
    await store.saveProjectSelection('chat-b', { designId: null, skillIds: ['s2'] });

    await store.loadLibrary('chat-a', { force: true });
    expect(store.projectSelection.get()).toEqual({ designId: 'builtin:design.x', skillIds: ['s1'] });

    await store.loadLibrary('chat-b', { force: true });
    expect(store.projectSelection.get()).toEqual({ designId: null, skillIds: ['s2'] });

    await store.loadLibrary('chat-new', { force: true });
    expect(store.projectSelection.get()).toEqual({ designId: null, skillIds: [] });
  });

  it('leaves team mode as it was: the selection only', async () => {
    const { store } = await freshStore(false);

    await store.loadLibrary(null);
    expect(store.librarySolo.get()).toBe(false);
    expect(await store.detectSoloLibrary()).toBe(false);

    store.projectSelection.set({ designId: 'd1', skillIds: ['s1'] });
    expect(store.libraryForRequest(true)).toEqual({ library: { designId: 'd1', skillIds: ['s1'] } });
    expect(store.libraryForRequest(false)).toEqual({});
  });
});
