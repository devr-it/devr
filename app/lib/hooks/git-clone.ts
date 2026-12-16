import { userMessage } from '~/utils/userMessage';

/*
 * Pure pieces of cloning a repository into the project: reading the URL the
 * user typed, building the auth header, retrying flaky connections and turning
 * isomorphic-git's errors into one message a person can act on.
 */

/** Same-origin proxy that forwards git's smart-HTTP requests (see routes/api.git-proxy.$.ts). */
export const GIT_PROXY_PATH = '/api/git-proxy';

export interface GitCredentials {
  username: string;
  password: string;
}

/** `https://host/owner/repo.git#feature/x` → the URL git fetches and the branch to check out. */
export function splitRepoUrl(input: string): { url: string; ref?: string } {
  const trimmed = input.trim();
  const hash = trimmed.indexOf('#');

  if (hash === -1) {
    return { url: trimmed };
  }

  const ref = trimmed.slice(hash + 1).trim();

  return { url: trimmed.slice(0, hash), ref: ref || undefined };
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** `Basic base64(user:password)`, UTF-8 safe. */
export function basicAuthorization({ username, password }: GitCredentials): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);

  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return `Basic ${btoa(binary)}`;
}

/** Thrown from isomorphic-git's onAuthFailure so the failure keeps the host it was for. */
export class GitAuthError extends Error {
  constructor(readonly host: string) {
    super(`Authentication failed for ${host}. Check that GitHub is connected with access to this repository.`);
    this.name = 'GitAuthError';
  }
}

export type CloneFailureKind = 'auth' | 'unauthorized' | 'not-found' | 'network' | 'other';

export interface CloneFailure {
  kind: CloneFailureKind;
  message: string;
}

const NETWORK_PATTERNS = ['ENOTFOUND', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'Failed to fetch', 'NetworkError'];

export const CLONE_MESSAGES = {
  unauthorized: 'This repository needs access. Connect GitHub in Hub → Connectors with access to it.',
  notFound: 'Repository not found. Check the URL and that the repository exists.',
  network: 'Could not reach the repository after several attempts. Check your connection and try again.',
} as const;

function statusCodeOf(error: unknown): number | undefined {
  const data = (error as { data?: { statusCode?: unknown } } | null)?.data;

  return typeof data?.statusCode === 'number' ? data.statusCode : undefined;
}

export function describeCloneError(error: unknown): CloneFailure {
  if (error instanceof GitAuthError) {
    return { kind: 'auth', message: error.message };
  }

  const text = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown } | null)?.code;
  const status = statusCodeOf(error);

  if (text.includes('Authentication failed')) {
    return { kind: 'auth', message: text };
  }

  // onAuth answered { cancel: true }: a private repository and no GitHub connection.
  if (code === 'UserCanceledError' || status === 401 || status === 403 || /\b(401|403)\b/.test(text)) {
    return { kind: 'unauthorized', message: CLONE_MESSAGES.unauthorized };
  }

  if (status === 404 || /\b404\b/.test(text)) {
    return { kind: 'not-found', message: CLONE_MESSAGES.notFound };
  }

  if (NETWORK_PATTERNS.some((pattern) => text.includes(pattern))) {
    return { kind: 'network', message: CLONE_MESSAGES.network };
  }

  return { kind: 'other', message: `Failed to clone the repository: ${userMessage(error, 'Try again.')}` };
}

export interface RetryOptions {
  /** Further attempts after the first one. */
  retries?: number;
  wait?: (attempt: number) => Promise<void>;
}

const backoff = (attempt: number) => new Promise<void>((resolve) => setTimeout(resolve, 1000 * attempt));

/** Runs `attempt`, trying again (with a growing pause) only while the failure is a network one. */
export async function cloneWithRetry<T>(attempt: () => Promise<T>, { retries = 3, wait = backoff }: RetryOptions = {}) {
  for (let tries = 0; ; tries++) {
    try {
      return await attempt();
    } catch (error) {
      if (tries >= retries || describeCloneError(error).kind !== 'network') {
        throw error;
      }

      await wait(tries + 1);
    }
  }
}
