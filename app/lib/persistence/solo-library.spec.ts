import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSoloItem,
  deleteSoloItem,
  duplicateSoloItem,
  getSoloItem,
  importSoloSkills,
  listSoloItems,
  newId,
  resetSoloLibraryForTests,
  updateSoloItem,
} from './solo-library';
import { DEFAULT_TOKENS } from '~/lib/team/library';

/* A fresh fake IndexedDB per test, so nothing leaks between cases. */

const skill = (name: string, instructions = 'Follow these rules on every screen.') => ({
  kind: 'skill',
  name,
  description: `${name} rules`,
  instructions,
  tags: ['own'],
  icon: 'i-ph:lightning',
});

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  resetSoloLibraryForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetSoloLibraryForTests();
});

describe('solo library storage', () => {
  it('creates, reads, updates and deletes items in the team item shape', async () => {
    const created = await createSoloItem(skill('Release notes'));

    expect(created).toMatchObject({
      kind: 'skill',
      name: 'Release notes',
      canEdit: true,
      builtIn: false,
      isDefault: false,
      tokens: null,
    });
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await getSoloItem(created.id)).toEqual(created);

    const updated = await updateSoloItem(created.id, { ...skill('Release notes v2'), kind: 'design' });
    expect(updated).toMatchObject({ id: created.id, name: 'Release notes v2', kind: 'skill' });

    await deleteSoloItem(created.id);
    expect(await getSoloItem(created.id)).toBeNull();
    expect(await listSoloItems()).toEqual([]);
  });

  it('validates like the team library', async () => {
    await expect(createSoloItem(skill('Too short', 'Hi'))).rejects.toThrow(/at least a sentence/);
    await expect(createSoloItem({ kind: 'design', name: 'No tokens' })).rejects.toThrow(/tokens/);
    await expect(
      createSoloItem({
        kind: 'design',
        name: 'Bad logo',
        tokens: { ...DEFAULT_TOKENS, logoSvg: '<svg onload="x()"></svg>' },
      }),
    ).rejects.toThrow();
    await expect(updateSoloItem('missing', skill('Anything'))).rejects.toThrow(/no longer exists/);
  });

  it('keeps design tokens and duplicates any item as the person’s own', async () => {
    const design = await createSoloItem({ kind: 'design', name: 'Night', tokens: DEFAULT_TOKENS });
    expect(design.tokens).toEqual(DEFAULT_TOKENS);

    const copy = await duplicateSoloItem({ ...design, id: 'builtin:design.x', builtIn: true, canEdit: false });
    expect(copy).toMatchObject({ name: 'Night copy', kind: 'design', canEdit: true, builtIn: false });
    expect(copy.id).not.toBe(design.id);
    expect((await listSoloItems()).map((item) => item.name).sort()).toEqual(['Night', 'Night copy']);
  });

  it('lists newest first', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    await createSoloItem(skill('Older'));
    vi.setSystemTime(new Date('2026-02-01T00:00:00Z'));
    await createSoloItem(skill('Newer'));
    vi.useRealTimers();

    expect((await listSoloItems()).map((item) => item.name)).toEqual(['Newer', 'Older']);
  });

  it('imports with the team rules: duplicates, existing names, replace and built-in names', async () => {
    const existing = await createSoloItem(skill('Release notes'));

    const first = await importSoloSkills(
      [
        { name: 'Accessibility checks', description: 'a11y', instructions: 'Label every control properly.', tags: [] },
        { name: 'accessibility CHECKS', instructions: 'Twice in one import, should be skipped.' },
        { name: 'release notes', instructions: 'A new version of the release notes rules.' },
        { name: 'Security baseline', instructions: 'Would shadow the built-in skill of this name.' },
        { name: 'Broken', instructions: 'short' },
      ],
      { reservedNames: ['Security baseline'] },
    );

    expect(first.created).toBe(1);
    expect(first.updated).toBe(0);
    expect(first.skipped.map((entry) => entry.reason)).toEqual([
      'Appears twice in this import',
      'Already in the library',
      'A built-in skill has this name',
      'Write the skill instructions (at least a sentence)',
    ]);

    const second = await importSoloSkills([{ name: 'Release Notes', instructions: 'Replaced instructions here.' }], {
      replace: true,
    });

    expect(second).toEqual({ created: 0, updated: 1, skipped: [] });

    const replaced = await getSoloItem(existing.id);
    expect(replaced?.instructions).toBe('Replaced instructions here.');
    expect(replaced?.icon).toBe('i-ph:lightning');
    expect(await listSoloItems()).toHaveLength(2);
  });

  it('makes v4 ids without crypto.randomUUID too', () => {
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => bytes.fill(7) });
    expect(newId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('fails clearly without IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined);
    await expect(listSoloItems()).rejects.toThrow(/IndexedDB is unavailable/);
  });
});
