import { atom, computed } from 'nanostores';
import type { ComponentType } from 'react';
import { getViewer, type GitHubUser } from './api';
import { removeSecureCookie } from '~/lib/api/secure-cookies';

/*
 * The person's GitHub connection: a token they created and the account it
 * belongs to. Kept in this browser only.
 */

export const GITHUB_CONNECTION_KEY = 'github_connection';

export interface GitHubConnection {
  token: string;
  user: GitHubUser;
}

const inBrowser = typeof window !== 'undefined';

function readSaved(): GitHubConnection | null {
  if (!inBrowser) {
    return null;
  }

  try {
    const saved = JSON.parse(localStorage.getItem(GITHUB_CONNECTION_KEY) || 'null') as Partial<GitHubConnection> | null;
    return saved?.token && saved.user?.login ? { token: saved.token, user: saved.user } : null;
  } catch {
    return null;
  }
}

export const githubConnection = atom<GitHubConnection | null>(readSaved());

export const isGitHubConnected = computed(githubConnection, (connection) => Boolean(connection));

/** Checks the token with GitHub, then keeps it. Throws a readable error when GitHub refuses it. */
export async function connectGitHub(token: string): Promise<GitHubConnection> {
  const trimmed = token.trim();

  if (!trimmed) {
    throw new Error('Paste a GitHub token first.');
  }

  const user = await getViewer(trimmed);

  const connection = {
    token: trimmed,
    user: { login: user.login, name: user.name, avatar_url: user.avatar_url, html_url: user.html_url },
  };

  localStorage.setItem(GITHUB_CONNECTION_KEY, JSON.stringify(connection));
  githubConnection.set(connection);

  return connection;
}

/**
 * A GitHub connection the server keeps for the person (Devr Cloud's "Connect GitHub"): held in
 * memory for this page only, never written to the browser's storage.
 */
export function adoptServerConnection(connection: GitHubConnection | null) {
  githubConnection.set(connection);
}

/** Devr Cloud's "Connect GitHub" (GitHub's own sign-in, repo access asked for only then); null in Community. */
export interface GitHubCodeConnect {
  Connect: ComponentType<{ submitLabel?: string }>;

  /** Forgets the person's GitHub access on the server and in this page. */
  disconnect(): Promise<void>;
}

export function disconnectGitHub() {
  localStorage.removeItem(GITHUB_CONNECTION_KEY);
  githubConnection.set(null);
}

/** Git credentials for a clone, when the URL is on GitHub and the person is connected. */
export function gitCredentialsFor(url: string): { username: string; password: string } | null {
  const connection = githubConnection.get();

  try {
    if (connection && new URL(url).hostname === 'github.com') {
      return { username: 'x-access-token', password: connection.token };
    }
  } catch {
    // Not a URL: no credentials.
  }

  return null;
}

if (inBrowser) {
  // These cookies carried the token to the server on every request; nothing reads them now.
  removeSecureCookie('githubToken');
  removeSecureCookie('githubUsername');
}
