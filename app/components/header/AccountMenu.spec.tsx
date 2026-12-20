import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountMenu } from './AccountMenu';
import { setTheme, themeStore } from '~/lib/stores/theme';

type StudioUser = {
  name: string;
  email: string;
  role: 'owner' | 'admin' | 'member';
  photoUrl: string | null;
  teamName?: string;
} | null;

function renderMenu(studioUser: StudioUser) {
  const router = createMemoryRouter(
    [{ id: 'root', path: '/', loader: () => ({ studioUser, edition: 'community' }), element: <AccountMenu /> }],
    { initialEntries: ['/'] },
  );

  render(<RouterProvider router={router} />);
}

const ADMIN: StudioUser = { name: 'Adam Admin', email: 'adam@example.com', role: 'admin', photoUrl: null };

async function openWithKeyboard() {
  const trigger = await screen.findByRole('button', { name: /Account menu/ });
  trigger.focus();

  await act(async () => {
    fireEvent.keyDown(trigger, { key: 'Enter' });
  });

  return { trigger, menu: await screen.findByRole('menu') };
}

/** Every item in order, plain or checkbox. */
const menuItems = (menu: HTMLElement) => Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]'));

afterEach(() => setTheme('light'));

describe('AccountMenu', () => {
  it('shows initials on a button that opens a menu', async () => {
    renderMenu(ADMIN);

    const trigger = await screen.findByRole('button', { name: 'Account menu for Adam Admin' });
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveTextContent('AA');
    expect(trigger.querySelector('img')).toBeNull();
  });

  it('lists who you are and the places that are yours, then Sign out', async () => {
    renderMenu(ADMIN);

    const { menu, trigger } = await openWithKeyboard();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(within(menu).getByText('Adam Admin')).toBeInTheDocument();
    expect(within(menu).getByText('adam@example.com')).toBeInTheDocument();
    expect(within(menu).getByText('Admin')).toBeInTheDocument();

    const labels = menuItems(menu).map((item) => item.textContent?.trim());
    expect(labels).toEqual(['Settings', 'Team and access', 'Hub', 'Dark mode', 'Sign out']);
    expect(within(menu).getByRole('menuitem', { name: 'Team and access' })).toHaveAttribute('href', '/team');
    expect(document.querySelector('form[action="/logout"][method="post"]')).not.toBeNull();
  });

  it('says which account and team you are signed in to', async () => {
    renderMenu({ ...ADMIN!, teamName: 'Olivia’s team' });

    const { menu } = await openWithKeyboard();
    expect(within(menu).getByText('Signed in as')).toBeInTheDocument();
    expect(within(menu).getByText('adam@example.com')).toBeInTheDocument();
    expect(within(menu).getByText('Olivia’s team')).toBeInTheDocument();
  });

  it('moves with the arrow keys, and Escape closes it and returns focus', async () => {
    renderMenu(ADMIN);

    const { menu, trigger } = await openWithKeyboard();
    const items = menuItems(menu);

    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? menu, { key: 'ArrowDown' });
    });
    expect(items).toContain(document.activeElement);

    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? menu, { key: 'Escape' });
    });
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('switches between light and dark without closing', async () => {
    renderMenu(ADMIN);

    const { menu } = await openWithKeyboard();
    const dark = within(menu).getByRole('menuitemcheckbox', { name: /Dark mode/ });
    expect(dark).toHaveAttribute('aria-checked', 'false');

    await act(async () => {
      fireEvent.click(dark);
    });
    expect(themeStore.get()).toBe('dark');
    expect(screen.getByRole('menuitemcheckbox', { name: /Dark mode/ })).toHaveAttribute('aria-checked', 'true');
  });

  it('members get no Team link', async () => {
    renderMenu({ ...ADMIN!, name: 'Maya Member', role: 'member' });

    const { menu } = await openWithKeyboard();
    expect(within(menu).queryByRole('menuitem', { name: 'Team and access' })).not.toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('without a team account shows no Sign out', async () => {
    renderMenu(null);

    const { menu } = await openWithKeyboard();
    expect(within(menu).getByText('Saved on this computer')).toBeInTheDocument();
    expect(within(menu).queryByText('Signed in as')).not.toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Sign out' })).not.toBeInTheDocument();
    expect(document.querySelector('form[action="/logout"]')).toBeNull();
  });
});
