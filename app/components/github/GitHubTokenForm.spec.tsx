import { githubCodeConnect } from '@devr/cloud/github-code';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GitHubTokenForm } from './GitHubTokenForm';

/*
 * Connecting GitHub for code (copy an app's code to one's repositories, open one of them).
 * Devr Cloud: GitHub's own "Connect" page, never a token to paste. Community: the token form.
 */

const team = vi.hoisted(() => ({ value: null as null | { platformKeysOnly: boolean } }));

vi.mock('~/lib/hooks/useTeamDefaults', () => ({ useTeamDefaults: () => team.value }));

beforeEach(() => {
  team.value = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ available: true, connection: null })),
  );
});

describe('Connect GitHub', () => {
  // Only with the Cloud code (the public Community tree has none).
  it.skipIf(!githubCodeConnect)(
    'is GitHub’s own page in Devr Cloud, asked for only now, and never needed to publish',
    async () => {
      team.value = { platformKeysOnly: true };
      window.history.replaceState(null, '', '/chat/abc?x=1');
      render(<GitHubTokenForm submitLabel="Connect" />);

      const link = screen.getByRole('link', { name: 'Connect' });
      expect(link.getAttribute('href')).toBe(`/api/github-code?connect=1&next=${encodeURIComponent('/chat/abc?x=1')}`);
      expect(screen.getByText(/never need GitHub to publish/)).toBeTruthy();
      expect(screen.queryByLabelText('GitHub token')).toBeNull();
      expect(screen.queryByText(/Create a token/)).toBeNull();
      await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/github-code', expect.anything()));
    },
  );

  it('keeps the token form in Community', () => {
    team.value = { platformKeysOnly: false };
    render(<GitHubTokenForm />);

    expect(screen.getByLabelText('GitHub token')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Create a token' })).toBeTruthy();
    expect(screen.queryByText(/never need GitHub to publish/)).toBeNull();
  });
});
