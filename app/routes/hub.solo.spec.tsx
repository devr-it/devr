import * as rtl from '@testing-library/react';
import * as fakeIdb from 'fake-indexeddb';
import * as rr from 'react-router';
import { afterEach, it, describe, beforeEach, vi, expect } from 'vitest';
import HubRoute from './hub';
import * as soloStore from '~/lib/persistence/storage/solo-library';
import * as lib from '~/lib/team/library';

/*
 * The Hub with no team workspace: the person's own skills and design systems
 * live in this browser (fake IndexedDB here) and the built-ins come from
 * GET /api/hub?solo=1.
 */

const askConfirm = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));

vi.mock('~/components/ui/ConfirmHost', () => ({ confirmAction: askConfirm }));
vi.mock('~/components/connectors/ConnectorsManager', () => ({
  ConnectorsManager: () => <section data-testid="connector-list">Connectors</section>,
}));
vi.mock('~/components/hub/DesignPreview', () => ({ DesignPreview: () => <figure />, DesignSwatch: () => <i /> }));

function seeded(key: string, kind: lib.LibraryItem['kind'], name: string): lib.LibraryItem {
  const isDesign = kind === 'design';
  return {
    id: `builtin:${key}`,
    kind,
    name,
    description: `${name} (shipped)`,
    icon: '',
    instructions: 'Shipped guidance.',
    tags: [],
    tokens: isDesign ? lib.DEFAULT_TOKENS : null,
    visibility: 'team',
    isDefault: isDesign,
    builtIn: true,
    createdBy: null,
    createdById: null,
    updatedAt: '',
    canEdit: false,
  };
}

const SHIPPED = [
  seeded('skill.forms', 'skill', 'Forms & validation'),
  seeded('design.editorial', 'design', 'Editorial'),
];

const PACK = {
  label: 'DietrichGebert/ponytail',
  license: 'LICENSE',
  skills: [
    {
      name: 'ponytail',
      description: 'Small diffs. · From github.com/DietrichGebert/ponytail (LICENSE)',
      instructions: 'Prefer the smallest readable change.',
      tags: ['github'],
      source: 'skills/ponytail/SKILL.md',
    },
  ],
};

const asJson = (payload: unknown, status = 200) => Response.json(payload, { status });

const network = vi.fn((target: RequestInfo | URL, _init?: RequestInit) => {
  const where = String(target);

  if (where === '/api/hub?solo=1') {
    return Promise.resolve(asJson({ items: SHIPPED, isAdmin: false, solo: true }));
  }

  if (where === '/api/hub/skill-pack') {
    return Promise.resolve(asJson(PACK));
  }

  return Promise.resolve(asJson({ error: 'missing' }, 404));
});

function openHub(at: string) {
  const hubRoute = {
    path: '/hub',
    element: <HubRoute />,
    loader: () => ({ teamMode: false, isAdmin: false }),
    hydrateFallbackElement: <span />,
  };

  const memory = rr.createMemoryRouter([hubRoute], { initialEntries: [at] });
  rtl.render(<rr.RouterProvider router={memory} />);
}

const press = (target: HTMLElement) =>
  rtl.act(async () => {
    rtl.fireEvent.click(target);
  });

/** Opens an item's "More" menu (Radix opens on keyboard Enter in jsdom) and picks an entry. */
const fromMenu = async (itemName: string, entry: string) => {
  const trigger = rtl.screen.getByRole('button', { name: `More for ${itemName}` });

  await rtl.act(async () => {
    rtl.fireEvent.keyDown(trigger, { key: 'Enter' });
  });
  await press(await rtl.screen.findByRole('menuitem', { name: entry }));
};

const restoreStubs = () => vi.unstubAllGlobals();
const savedNames = async () => (await soloStore.listSoloItems()).map((entry) => entry.name);

beforeEach(() => {
  vi.stubGlobal('indexedDB', new fakeIdb.IDBFactory());
  vi.stubGlobal('IDBKeyRange', fakeIdb.IDBKeyRange);
  vi.stubGlobal('fetch', network);
  soloStore.resetSoloLibraryForTests();
  askConfirm.mockClear();
  network.mockClear();
});

afterEach(() => {
  rtl.cleanup();
  restoreStubs();
  soloStore.resetSoloLibraryForTests();
});

describe('solo Hub', () => {
  it('lists built-in skills read-only alongside import, pack and new-skill actions, with no team calls', async () => {
    openHub('/hub');

    const { screen } = rtl;

    expect(await screen.findByText('Forms & validation')).toBeTruthy();
    expect(screen.getByText(/Yours are saved in this browser/)).toBeTruthy();
    expect(screen.queryByText(/kept in a team workspace/)).toBeNull();
    expect(screen.getByText('Built-in')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Featured skill packs' })).toBeTruthy();

    for (const label of [/Add a skill pack from GitHub/, /Import skills/, /New skill/]) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }

    expect(screen.queryByTitle(/Refine in the Studio/)).toBeNull();
    expect(screen.queryByTitle('Delete')).toBeNull();

    const urls = network.mock.calls.map(([target]) => String(target));
    expect(urls).not.toContain('/api/hub');
    expect(urls).not.toContain('/api/team-config');
  });

  it('saves a new skill locally and removes it again once deletion is confirmed', async () => {
    openHub('/hub?tab=skills');

    const { screen, within } = rtl;
    await screen.findByText('Forms & validation');

    rtl.fireEvent.click(screen.getByRole('button', { name: /New skill/ }));

    const form = await screen.findByRole('dialog', { name: 'New skill' });
    expect(within(form).queryByText('Who can use it')).toBeNull();

    rtl.fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Commit style' } });
    rtl.fireEvent.change(within(form).getByLabelText('Instructions the AI follows'), {
      target: { value: 'Imperative subject line under fifty characters.' },
    });
    await press(within(form).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Commit style')).toBeTruthy();
    expect(await savedNames()).toEqual(['Commit style']);
    expect(screen.getByRole('tab', { name: /Skills/ }).textContent).toContain('2');

    await fromMenu('Commit style', 'Delete');

    expect(askConfirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete "Commit style"?' }));
    await rtl.waitFor(() => expect(screen.queryByText('Commit style')).toBeNull());
    expect(await savedNames()).toEqual([]);
  });

  it('makes an editable local copy when a built-in design system is duplicated', async () => {
    openHub('/hub?tab=designs');

    const { screen } = rtl;

    expect(await screen.findByText('Editorial')).toBeTruthy();
    expect(screen.getByText('Recommended')).toBeTruthy();

    await fromMenu('Editorial', 'Duplicate');

    expect(await screen.findByText('Editorial copy')).toBeTruthy();

    const stored = await soloStore.listSoloItems();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      kind: 'design',
      name: 'Editorial copy',
      canEdit: true,
      tokens: lib.DEFAULT_TOKENS,
    });
  });

  it('imports a featured pack via the server download and stores it in the browser', async () => {
    openHub('/hub');

    const { screen, within } = rtl;
    await screen.findByText('Forms & validation');

    await press(screen.getByRole('button', { name: 'Add Ponytail' }));

    const sheet = await screen.findByRole('dialog', { name: 'Add a skill pack' });
    expect(await within(sheet).findByText('ponytail')).toBeTruthy();
    expect(within(sheet).getByText('Saved in this browser')).toBeTruthy();
    expect(within(sheet).queryByRole('combobox', { name: 'Who can use them' })).toBeNull();

    await press(within(sheet).getByRole('button', { name: 'Import 1' }));

    await rtl.waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add a skill pack' })).toBeNull());
    expect(await screen.findByText('ponytail')).toBeTruthy();
    expect(await savedNames()).toEqual(['ponytail']);

    const packCall = network.mock.calls.find(([target]) => String(target) === '/api/hub/skill-pack');
    expect(packCall?.[1]?.method).toBe('POST');
  });

  it('keeps the connectors tab available', async () => {
    openHub('/hub?tab=connectors');

    expect(await rtl.screen.findByTestId('connector-list')).toBeTruthy();
  });
});
