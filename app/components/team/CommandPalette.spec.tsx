import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandPalette } from './CommandPalette';
import { ShortcutsSheet } from './ShortcutsSheet';
import { openCommandPalette } from './studio-events';

const paletteData = {
  projects: [
    { ref: 'p1', name: 'Room booking', updatedAt: new Date().toISOString(), live: true, slug: 'rooms' },
    { ref: 'p2', name: 'Expense claims', updatedAt: new Date().toISOString(), live: false, slug: null },
  ],
  library: [],
};

function renderPalette(isAdmin: boolean, cloud = false) {
  return render(
    <MemoryRouter>
      <CommandPalette isAdmin={isAdmin} cloud={cloud} />
      <ShortcutsSheet />
    </MemoryRouter>,
  );
}

/** Fires `trigger` inside act and lets one round of promises (the palette's fetch) resolve. */
const settle = (trigger: () => void) =>
  act(async () => {
    trigger();
    await Promise.resolve();
  });

async function openPalette() {
  await settle(openCommandPalette);
  await settle(() => undefined);

  return screen.getByRole('dialog', { name: 'Command palette' });
}

describe('CommandPalette', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(paletteData), { status: 200 })),
    );
  });

  afterEach(() => void vi.unstubAllGlobals());

  it('opens with ⌘K and lists actions, projects, apps and help', async () => {
    renderPalette(true);

    await settle(() => fireEvent.keyDown(window, { key: 'k', metaKey: true }));

    const dialog = await screen.findByRole('dialog', { name: 'Command palette' });

    expect(within(dialog).getByText('New project')).toBeTruthy();
    expect(within(dialog).getByText('Invite a teammate')).toBeTruthy();
    expect(within(dialog).getByText('Keyboard shortcuts')).toBeTruthy();
    expect(await within(dialog).findAllByText('Room booking')).toHaveLength(2); // the project and its app
  });

  it('finds settings sections by name', async () => {
    renderPalette(true);

    const dialog = await openPalette();
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Search' }), { target: { value: 'usage' } });

    expect(within(dialog).getByText('Usage')).toBeTruthy();
  });

  it('hides admin-only commands from members', async () => {
    renderPalette(false);

    const dialog = await openPalette();

    expect(within(dialog).queryByText('Invite a teammate')).toBeNull();
    expect(within(dialog).queryByText('Where your apps go')).toBeNull();
    expect(within(dialog).queryByText('Build speed')).toBeNull();

    // The Team page sends members away, so they are not offered it.
    expect(within(dialog).queryByText('Team & access')).toBeNull();
  });

  it('lists the same settings sections as Settings: members see their Usage, and Cloud sections in Devr Cloud', async () => {
    const { SETTINGS_SECTIONS, visibleSections } = await import('~/components/settings/sections');
    const cloudOnly = SETTINGS_SECTIONS.filter((section) => section.cloudOnly).map((section) => section.label);

    for (const [isAdmin, cloud] of [
      [false, false],
      [false, true],
      [true, false],
      [true, true],
    ] as const) {
      const view = renderPalette(isAdmin, cloud);
      const dialog = await openPalette();

      const listed: string[] = visibleSections(isAdmin, true, cloud).map((section) => section.label);
      const search = within(dialog).getByRole('textbox', { name: 'Search' });

      for (const label of ['Account', 'Where your apps go', 'Usage', 'Build speed', 'Help', ...cloudOnly]) {
        fireEvent.change(search, { target: { value: label } });

        const shown = within(dialog).queryAllByText(label).length > 0;
        expect([label, shown]).toEqual([label, listed.includes(label)]);
      }

      for (const label of cloudOnly) {
        expect(listed.includes(label)).toBe(cloud);
      }

      expect(listed).toContain('Usage');

      view.unmount();
    }
  });

  it('opens the shortcuts sheet from the palette', async () => {
    renderPalette(true);

    const dialog = await openPalette();
    fireEvent.click(within(dialog).getByText('Keyboard shortcuts'));

    expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull();
  });
});

describe('ShortcutsSheet', () => {
  it('opens on "?" but not while typing', async () => {
    render(
      <MemoryRouter>
        <input aria-label="field" />
        <ShortcutsSheet />
      </MemoryRouter>,
    );

    fireEvent.keyDown(screen.getByLabelText('field'), { key: '?' });
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull();

    await settle(() => fireEvent.keyDown(document.body, { key: '?' }));

    const sheet = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });

    expect(within(sheet).getByText('Search and run anything')).toBeTruthy();

    await settle(() => fireEvent.keyDown(window, { key: 'Escape' }));

    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull();
  });

  it('neither lists nor opens Team for a member', async () => {
    const at = (role: string) =>
      render(
        <MemoryRouter initialEntries={['/projects']}>
          <ShortcutsSheet role={role} />
          <Where />
        </MemoryRouter>,
      );

    const goTeam = async () => {
      await settle(() => fireEvent.keyDown(document.body, { key: 'g' }));
      await settle(() => fireEvent.keyDown(document.body, { key: 't' }));
    };

    const member = at('member');
    await goTeam();
    expect(screen.getByTestId('where').textContent).toBe('/projects');
    await settle(() => fireEvent.keyDown(document.body, { key: '?' }));
    expect(screen.queryByText('Team')).toBeNull();
    member.unmount();

    at('admin');
    await goTeam();
    expect(screen.getByTestId('where').textContent).toBe('/team');
    await settle(() => fireEvent.keyDown(document.body, { key: '?' }));
    expect(screen.getByText('Team')).toBeTruthy();
  });
});

const Where = () => <p data-testid="where">{useLocation().pathname}</p>;
