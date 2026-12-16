import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HubPage from './hub';
import type { LibraryItem } from '~/lib/team/library';

vi.mock('~/components/connectors/ConnectorsManager', () => ({
  ConnectorsManager: ({ query }: { query: string }) => <div data-testid="connectors">Connectors list ({query})</div>,
}));

vi.mock('~/components/hub/DesignPreview', () => ({
  DesignPreview: () => <div />,
  DesignSwatch: () => <span />,
}));

const skill = (id: string, name: string, description = 'Rules for the AI'): LibraryItem =>
  ({
    id,
    kind: 'skill',
    name,
    description,
    icon: '',
    instructions: 'Follow these rules always.',
    tags: [],
    tokens: null,
    visibility: 'team',
    canEdit: true,
    builtIn: false,
    isDefault: false,
    createdBy: 'Mona',
  }) as unknown as LibraryItem;

const ITEMS: LibraryItem[] = [
  skill('s1', 'Release notes'),
  skill('s2', 'ponytail-review', 'Review a change. · From github.com/DietrichGebert/ponytail (LICENSE)'),
  { ...skill('d1', 'Midnight fintech', 'Dark and calm'), kind: 'design' } as LibraryItem,
];

let fetchMock: ReturnType<typeof vi.fn>;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function renderHub(path: string) {
  const router = createMemoryRouter(
    [
      {
        path: '/hub',
        element: <HubPage />,
        loader: () => ({ teamMode: true, isAdmin: false }),
        hydrateFallbackElement: <p />,
      },
    ],
    { initialEntries: [path] },
  );

  render(<RouterProvider router={router} />);

  return router;
}

describe('Hub', () => {
  beforeEach(() => {
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);

      if (url === '/api/hub') {
        return json({ items: ITEMS, isAdmin: false });
      }

      if (url === '/api/team-config') {
        return json({});
      }

      if (url === '/api/hub/skill-pack') {
        expect(JSON.parse(String(init?.body))).toEqual({ source: 'DietrichGebert/ponytail' });

        return json({
          label: 'DietrichGebert/ponytail',
          license: 'LICENSE',
          skills: [
            {
              name: 'ponytail',
              description: 'Write less code. · From github.com/DietrichGebert/ponytail (LICENSE)',
              instructions: 'Write less code, always.',
              tags: ['github', 'ponytail'],
              source: 'skills/ponytail/SKILL.md',
            },
          ],
        });
      }

      return json({ error: 'not found' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens on Skills with featured packs, the skills and a plain explanation', async () => {
    renderHub('/hub');

    expect(await screen.findByRole('heading', { name: 'Hub', level: 1 })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Skills/ }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByText('Release notes')).toBeTruthy();
    expect(screen.queryByText('Midnight fintech')).toBeNull();
    expect(screen.getByText(/A skill is a set of written rules/)).toBeTruthy();

    const featured = screen.getByRole('region', { name: 'Featured skill packs' });
    expect(within(featured).getByText('Ponytail')).toBeTruthy();
    expect(within(featured).getByText('1 skill added')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Add a skill pack from GitHub/ })).toBeTruthy();
  });

  it('keeps the tab in the URL and searches within it', async () => {
    const router = renderHub('/hub?tab=skills');
    await screen.findByText('Release notes');

    fireEvent.click(screen.getByRole('tab', { name: /Design systems/ }));

    await waitFor(() => expect(router.state.location.search).toBe('?tab=designs'));
    expect(await screen.findByText('Midnight fintech')).toBeTruthy();
    expect(screen.queryByText('Release notes')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Featured skill packs' })).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: /Skills/ }));
    await screen.findByText('Release notes');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search skills' }), {
      target: { value: 'nothing-like-this' },
    });
    expect(await screen.findByText(/Nothing matches/)).toBeTruthy();
  });

  it('shows connectors in their own tab, with search', async () => {
    renderHub('/hub?tab=connectors');

    expect(await screen.findByTestId('connectors')).toBeTruthy();
    expect(screen.getByText(/A connector is a service the AI can use/)).toBeTruthy();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search connectors' }), { target: { value: 'git' } });
    expect(await screen.findByText('Connectors list (git)')).toBeTruthy();
  });

  it('adds a featured pack: reads it from GitHub and shows the import preview', async () => {
    renderHub('/hub');
    await screen.findByText('Release notes');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add Ponytail' }));
    });

    const dialog = await screen.findByRole('dialog', { name: 'Add a skill pack' });
    expect(await within(dialog).findByText('ponytail')).toBeTruthy();
    expect(within(dialog).getByText('DietrichGebert/ponytail · LICENSE')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Import 1' })).toBeTruthy();
  });
});
