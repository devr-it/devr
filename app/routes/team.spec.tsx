import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import TeamRoute from './team';

vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const at = '2026-12-16T10:00:00.000Z';

const DATA = {
  user: { id: 'o', name: 'Olivia Owner', role: 'owner' as const },
  team: {
    members: [
      {
        id: 'o',
        name: 'Olivia Owner',
        email: 'owner@example.com',
        role: 'owner',
        disabled: false,
        created_at: at,
        last_login_at: at,
      },
      {
        id: 'm',
        name: 'Maya Member',
        email: 'maya@example.com',
        role: 'member',
        disabled: false,
        created_at: at,
        last_login_at: null,
      },
      {
        id: 'd',
        name: 'Dan Disabled',
        email: 'dan@example.com',
        role: 'member',
        disabled: true,
        created_at: at,
        last_login_at: null,
      },
    ],
    invites: [{ email: 'nora@example.com', role: 'member', expires_at: '2026-12-23T10:00:00.000Z', created_at: at }],
  },
  activity: [
    {
      id: '1',
      at,
      actor_email: 'maya@example.com',
      actor_name: 'Maya Member',
      action: 'login.failure',
      target: null,
      ip: '10.0.0.1',
    },
    {
      id: '2',
      at,
      actor_email: 'owner@example.com',
      actor_name: 'Olivia Owner',
      action: 'invite.create',
      target: 'nora@example.com',
      ip: null,
    },
  ],
  connections: [{ id: 'github', name: 'GitHub', group: 'hosting', connected: true, href: '/workspace-keys' }],
};

function renderTeam(path = '/team') {
  const router = createMemoryRouter(
    [{ path: '/team', element: <TeamRoute />, loader: () => DATA, action: () => ({}), hydrateFallbackElement: <p /> }],
    { initialEntries: [path] },
  );

  render(<RouterProvider router={router} />);

  return router;
}

describe('Team page tabs', () => {
  it('opens on Members, with pending invites above the people', async () => {
    renderTeam();

    expect(await screen.findByRole('tab', { name: /Members/ })).toHaveAttribute('aria-selected', 'true');

    const panel = screen.getByRole('tabpanel');
    const invites = within(panel).getByRole('region', { name: 'Pending invites' });
    const people = within(panel).getByRole('region', { name: 'People with an account' });
    expect(within(invites).getByText('nora@example.com')).toBeInTheDocument();
    expect(within(people).getByText('Maya Member')).toBeInTheDocument();
    expect(invites.compareDocumentPosition(people) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('deep links to a tab', async () => {
    renderTeam('/team?tab=activity');

    expect(await screen.findByRole('tab', { name: /Activity/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('failed sign-in');
  });

  it('puts the chosen tab in the address, and Back returns to the previous one', async () => {
    const router = renderTeam();

    fireEvent.click(await screen.findByRole('tab', { name: /Organization/ }));
    await waitFor(() => expect(router.state.location.search).toBe('?tab=organization'));
    expect(await screen.findByRole('heading', { name: 'Hand over ownership' })).toBeInTheDocument();

    const organization = screen.getByRole('tab', { name: /Organization/ });
    organization.focus();
    fireEvent.keyDown(organization, { key: 'ArrowLeft' });
    await waitFor(() => expect(router.state.location.search).toBe('?tab=activity'));

    await act(async () => {
      await router.navigate(-1);
    });
    expect(screen.getByRole('tab', { name: /Organization/ })).toHaveAttribute('aria-selected', 'true');

    await act(async () => {
      await router.navigate(-1);
    });
    expect(router.state.location.search).toBe('');
    expect(screen.getByRole('tab', { name: /Members/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('opens the invite dialog from ?invite=1', async () => {
    renderTeam('/team?invite=1');

    expect(await screen.findByRole('heading', { name: 'Invite someone' })).toBeInTheDocument();
  });

  it('filters the people list', async () => {
    renderTeam();

    fireEvent.change(await screen.findByLabelText('Filter by status'), { target: { value: 'disabled' } });

    const panel = screen.getByRole('tabpanel');
    expect(within(panel).getByText('Dan Disabled')).toBeInTheDocument();
    expect(within(panel).queryByText('Maya Member')).not.toBeInTheDocument();
    expect(within(panel).queryByText('nora@example.com')).not.toBeInTheDocument();
  });
});
