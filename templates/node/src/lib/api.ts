/*
 * The one way the web app talks to the server. Every saved thing goes through
 * the API (never localStorage), and errors carry the server's message.
 * The session cookie is sent automatically; X-Requested-With marks the request
 * as coming from this app (the server refuses changes without it).
 */

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly fields: Record<string, string[]> = {},
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const response = await fetch(`/api${path}`, {
    ...rest,
    credentials: 'same-origin',
    headers: {
      'X-Requested-With': 'fetch',
      ...(json === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...rest.headers,
    },
    body: json === undefined ? rest.body : JSON.stringify(json),
  });

  if (response.status === 204) {
    return undefined as T;
  }

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new ApiError(data?.error?.message ?? `Request failed (${response.status})`, response.status, data?.error?.fields);
  }

  return data as T;
}

export interface Note {
  id: string;
  title: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'member';
}

/** The signed-in user, or null when signed out. */
export async function currentUser(): Promise<User | null> {
  try {
    return (await api<{ user: User }>('/auth/me')).user;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return null;
    }

    throw error;
  }
}

export const signIn = (email: string, password: string) =>
  api<{ user: User }>('/auth/login', { method: 'POST', json: { email, password } }).then((r) => r.user);

export const signUp = (email: string, password: string, name = '') =>
  api<{ user: User }>('/auth/signup', { method: 'POST', json: { email, password, name } }).then((r) => r.user);

export const signOut = () => api<void>('/auth/logout', { method: 'POST' });
