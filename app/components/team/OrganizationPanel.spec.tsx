import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OrganizationPanel } from './OrganizationPanel';
import { confirmAction } from '~/components/ui/ConfirmHost';
import type { HandoverConfirmation } from '~/lib/team/oauth';

vi.mock('~/components/ui/ConfirmHost', () => ({ confirmAction: vi.fn(async () => true) }));

const person = (id: string, name: string, role: 'owner' | 'member') => ({
  id,
  name,
  role,
  email: `${id}@example.com`,
  disabled: false,
  created_at: '2026-12-16T10:00:00.000Z',
  last_login_at: null,
});

function renderPanel(confirmation: HandoverConfirmation, transferTo = 'm') {
  const act = vi.fn();

  const element = (
    <OrganizationPanel
      viewer={{ id: 'o', role: 'owner' }}
      orgName="Olivia’s team"
      members={[person('o', 'Olivia Owner', 'owner'), person('m', 'Maya Member', 'member')]}
      invites={[]}
      act={act}
      busy={false}
      transferTo={transferTo}
      onTransferTo={vi.fn()}
      confirmation={confirmation}
    />
  );

  render(<RouterProvider router={createMemoryRouter([{ path: '/', element }])} />);

  return act;
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.mocked(confirmAction).mockClear();
});

const handOver = () => screen.getByRole('button', { name: 'Hand over' });

describe('Hand over ownership', () => {
  it('asks an owner with a password for it', async () => {
    const act = renderPanel({ method: 'password' });
    expect(handOver()).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'secret-password' } });
    fireEvent.click(handOver());

    await waitFor(() =>
      expect(act).toHaveBeenCalledWith({ intent: 'transfer-owner', memberId: 'm', password: 'secret-password' }),
    );
  });

  it('sends an owner without a password to the provider they sign in with, and back', () => {
    renderPanel({ method: 'provider', providers: ['google'], confirmed: false });

    expect(screen.queryByLabelText('Your password')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Confirm with Google' })).toHaveAttribute(
      'href',
      `/auth/google?next=${encodeURIComponent('/team?tab=organization&owner=m')}&intent=confirm`,
    );
    expect(handOver()).toBeDisabled();
  });

  it('asks for the new owner before confirming', () => {
    renderPanel({ method: 'provider', providers: ['google'], confirmed: false }, '');

    expect(screen.queryByRole('link', { name: /Confirm with/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Choose the new owner, then sign in with Google again/)).toBeInTheDocument();
  });

  it('hands over once confirmed, after asking', async () => {
    const act = renderPanel({ method: 'provider', providers: ['google'], confirmed: true });

    expect(screen.getByRole('status')).toHaveTextContent('Confirmed it’s you');
    fireEvent.click(handOver());

    await waitFor(() => expect(act).toHaveBeenCalledWith({ intent: 'transfer-owner', memberId: 'm' }));
    expect(confirmAction).toHaveBeenCalledOnce();
  });

  it('points to setting a password when no provider can be used', () => {
    renderPanel({ method: 'provider', providers: [], confirmed: false });
    expect(screen.getByRole('link', { name: 'set a password' })).toHaveAttribute('href', '/forgot');
  });
});
