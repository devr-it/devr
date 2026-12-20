import { fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import InviteRoute from './invite.$token';

const INVITE = { email: 'sara@example.com', role: 'member', teamName: 'Olivia’s team' };

function renderInvite(viewer: object | null, action: () => unknown = () => ({})) {
  const data = { invite: INVITE, viewer, minPasswordLength: 10, providers: [], token: 'tok' };

  const router = createMemoryRouter(
    [{ path: '/invite/:token', element: <InviteRoute />, loader: () => data, action, hydrateFallbackElement: <p /> }],
    { initialEntries: ['/invite/tok'] },
  );

  render(<RouterProvider router={router} />);
}

describe('Invitation page', () => {
  it('signed out, names the team and offers signing in for people who already use Devr', async () => {
    renderInvite(null);

    expect(await screen.findByRole('heading', { name: 'Join Olivia’s team' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create account' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login?next=%2Finvite%2Ftok');
  });

  it('says what to do when the account is in another team, and lets the team know', async () => {
    renderInvite({ email: INVITE.email, teamName: 'Sara’s team', match: 'other-team', canTell: true }, () => ({
      told: true,
    }));

    expect(await screen.findByRole('heading', { name: 'You’re in another team' })).toBeInTheDocument();
    expect(screen.getByText(/Nothing has changed/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create account' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Stay in Sara’s team' })).toHaveAttribute('href', '/');

    fireEvent.click(screen.getByRole('button', { name: 'Let them know' }));
    expect(await screen.findByRole('status')).toHaveTextContent(/can now see/);
  });

  it('warns someone signed in with another account that joining switches them', async () => {
    renderInvite({ email: 'other@example.com', teamName: 'Sara’s team', match: 'other-person', canTell: true });

    expect(await screen.findByRole('status')).toHaveTextContent(
      /signed in as other@example.com \(Sara’s team\).*separate account/,
    );
    expect(screen.getByRole('button', { name: 'Create account' })).toBeInTheDocument();
  });
});
