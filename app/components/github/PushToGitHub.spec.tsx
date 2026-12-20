import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { atom, map } from 'nanostores';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  pushProject: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('~/lib/stores/workspace/workbench', () => ({
  workbenchStore: {
    files: map({
      '/home/project/package.json': { type: 'file', content: '{}', isBinary: false },
      '/home/project/node_modules/x/index.js': { type: 'file', content: 'x', isBinary: false },
    }),
  },
}));
vi.mock('~/lib/stores/conversation/streaming', () => ({ streamingState: atom(false) }));
vi.mock('~/lib/persistence/history/useChatHistory', () => ({
  chatMetadata: atom(undefined),
  description: atom('Team CRM'),
}));
vi.mock('~/lib/github/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/lib/github/api')>()),
  pushProject: mocks.pushProject,
}));
vi.mock('react-toastify', () => ({ toast: { success: mocks.toastSuccess, error: vi.fn(), info: vi.fn() } }));

import { PushToGitHubButton } from './PushToGitHub';
import { githubConnection } from '~/lib/github/connection';

const user = { login: 'ada', name: 'Ada', avatar_url: '', html_url: 'https://github.com/ada' };

describe('Push to GitHub', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    githubConnection.set(null);
  });

  it('asks for a token first when GitHub is not connected', () => {
    render(<PushToGitHubButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Push to GitHub' }));

    expect(screen.getByLabelText('GitHub token')).toBeTruthy();
    expect(screen.queryByLabelText('Commit message')).toBeNull();
  });

  it('pushes the source files to a repository named after the project', async () => {
    githubConnection.set({ token: 'tok', user });
    mocks.pushProject.mockResolvedValue({
      created: true,
      commitUrl: 'https://github.com/ada/team-crm/commit/1',
      repo: { full_name: 'ada/team-crm', html_url: 'https://github.com/ada/team-crm' },
    });

    render(<PushToGitHubButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Push to GitHub' }));

    expect((screen.getByLabelText(/Repository/) as HTMLInputElement).value).toBe('team-crm');
    fireEvent.click(screen.getByRole('button', { name: 'Push' }));

    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalled());
    expect(mocks.pushProject).toHaveBeenCalledWith(
      'tok',
      {
        name: 'team-crm',
        private: true,
        message: 'Update from Devr',
        files: { 'package.json': { content: '{}', encoding: 'utf-8' } },
      },
      expect.any(Function),
    );
  });

  it('shows why GitHub refused and keeps the dialog open', async () => {
    githubConnection.set({ token: 'tok', user });
    mocks.pushProject.mockRejectedValue(new Error('This token is not allowed to do that.'));

    render(<PushToGitHubButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Push to GitHub' }));
    fireEvent.click(screen.getByRole('button', { name: 'Push' }));

    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'This token is not allowed to do that.');
    expect(screen.getByRole('button', { name: 'Push' })).toBeTruthy();
  });
});
