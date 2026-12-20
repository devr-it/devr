import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function load() {
  vi.resetModules();
  return await import('./connection');
}

const user = { login: 'ada', name: 'Ada', avatar_url: 'https://avatars/ada', html_url: 'https://github.com/ada' };

describe('GitHub connection', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('checks a token with GitHub before keeping it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ ...user, plan: 'pro' })),
    );

    const { connectGitHub, githubConnection, isGitHubConnected } = await load();

    await connectGitHub('  ghp_token  ');

    expect(githubConnection.get()).toEqual({ token: 'ghp_token', user });
    expect(isGitHubConnected.get()).toBe(true);
    expect(JSON.parse(localStorage.getItem('github_connection')!)).toEqual({ token: 'ghp_token', user });
  });

  it('keeps nothing when GitHub refuses the token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 401 })),
    );

    const { connectGitHub, githubConnection } = await load();

    await expect(connectGitHub('bad')).rejects.toThrow('did not accept this token');
    await expect(connectGitHub('   ')).rejects.toThrow('Paste a GitHub token');
    expect(githubConnection.get()).toBeNull();
    expect(localStorage.getItem('github_connection')).toBeNull();
  });

  it('restores a saved connection and forgets it on disconnect', async () => {
    localStorage.setItem('github_connection', JSON.stringify({ token: 't', user, extra: 'ignored' }));

    const { disconnectGitHub, githubConnection } = await load();

    expect(githubConnection.get()).toEqual({ token: 't', user });

    disconnectGitHub();
    expect(githubConnection.get()).toBeNull();
    expect(localStorage.getItem('github_connection')).toBeNull();
  });

  it('ignores a damaged saved connection', async () => {
    localStorage.setItem('github_connection', '{"token":"t"}');
    expect((await load()).githubConnection.get()).toBeNull();
  });

  it('offers git credentials only for github.com', async () => {
    localStorage.setItem('github_connection', JSON.stringify({ token: 't', user }));

    const { gitCredentialsFor } = await load();

    expect(gitCredentialsFor('https://github.com/ada/crm.git')).toEqual({ username: 'x-access-token', password: 't' });
    expect(gitCredentialsFor('https://gitlab.example.com/ada/crm.git')).toBeNull();
    expect(gitCredentialsFor('https://github.com.evil.test/ada/crm.git')).toBeNull();
    expect(gitCredentialsFor('not a url')).toBeNull();
  });
});
