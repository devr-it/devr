import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { InviteDialog } from './InviteDialog';

vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function renderDialog(answer: (form: FormData) => unknown, onClose = vi.fn(), manyTeams = false) {
  const received: FormData[] = [];

  const router = createMemoryRouter(
    [
      {
        path: '/team',
        element: <InviteDialog open onClose={onClose} manyTeams={manyTeams} />,
        action: async ({ request }) => {
          const form = await request.formData();
          received.push(form);

          return answer(form);
        },
      },
    ],
    { initialEntries: ['/team'] },
  );

  render(<RouterProvider router={router} />);

  return { received, onClose };
}

describe('InviteDialog', () => {
  it('asks for an email and a role, member by default', () => {
    renderDialog(() => ({}));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Invite someone' })).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveFocus();
    expect(screen.getByRole('radio', { name: /^Member/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /^Admin/ })).not.toBeChecked();
  });

  it('checks the email before sending anything', async () => {
    const { received } = renderDialog(() => ({}));

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'not-an-email' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid email address.');
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');
    expect(received).toHaveLength(0);
  });

  it('creates the invite with the chosen role and shows the link to copy', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    const { received } = renderDialog((form) => ({
      inviteLink: 'https://studio.example.com/invite/abc',
      inviteEmail: String(form.get('email')),
      inviteEmailed: false,
    }));

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.com' } });
    fireEvent.click(screen.getByRole('radio', { name: /^Admin/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }));

    expect(await screen.findByRole('heading', { name: 'Invite ready' })).toBeInTheDocument();
    expect(received[0].get('intent')).toBe('invite');
    expect(received[0].get('email')).toBe('ada@example.com');
    expect(received[0].get('role')).toBe('admin');
    expect(screen.getByLabelText('Invite link')).toHaveValue('https://studio.example.com/invite/abc');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    });
    expect(writeText).toHaveBeenCalledWith('https://studio.example.com/invite/abc');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument());
  });

  it('shows the server’s error next to the email', async () => {
    renderDialog(() => ({ error: 'That person already has an account.' }));

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'maya@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('That person already has an account.');
    expect(screen.queryByRole('heading', { name: 'Invite ready' })).not.toBeInTheDocument();
  });

  it('in Devr Cloud, says of every invite what happens if they already have an account', async () => {
    const answer = () => ({ inviteLink: 'https://devr.example.com/invite/abc', inviteEmail: 'ada@example.com' });
    renderDialog(answer, vi.fn(), true);

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }));

    expect(await screen.findByText(/If they already use Devr with this email in another team/)).toBeInTheDocument();
  });

  it('closes with Cancel', () => {
    const { onClose } = renderDialog(() => ({}));

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
  });
});
