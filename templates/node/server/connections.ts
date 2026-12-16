/*
 * Connections to people's own tools (Google Sheets, Slack, HubSpot, ...).
 * Declare each tool in devr.json:
 *
 *   { "connections": [{ "provider": "google-sheet", "scopes": ["https://www.googleapis.com/auth/spreadsheets"], "mode": "per-person" }] }
 *
 * provider: the tool's id in Nango's catalogue. mode: "per-person" (each person
 * connects their own account) or "shared" (one account for the whole app,
 * connected by an admin).
 *
 * Devr keeps every token: this server only ever sends the tool's API path
 * through Devr, which adds the person's token on its side. Published apps
 * get DEVR_CONNECTIONS_URL and DEVR_APP_KEY from Devr; without them
 * (the preview), calls fail with code "not_configured".
 *
 *   const tools = connectionsFor(c.get('user'));
 *   await tools.list();                        // [{ provider, label, mode, connected, ... }]
 *   await tools.connect('google-sheet');        // { connectLink } for the browser to open
 *   await tools.request('google-sheet', { path: '/v4/spreadsheets/<id>/values/Sheet1!A1:D20' });
 *   await tools.disconnect('google-sheet');
 */

export interface ConnectionPerson {
  id: string;
  email?: string;
  name?: string;
  role?: string;
}

export interface Connection {
  provider: string;
  label: string;
  mode: 'per-person' | 'shared';
  connected: boolean;
  connectedAt: string | null;
  broken: boolean;
  available: boolean;
  canManage: boolean;
}

export interface ConnectionRequest {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

  /** Path on the tool's own API, like "/v4/spreadsheets/<id>/values/Sheet1!A1:D20". */
  path: string;
  query?: Record<string, string | number | boolean | (string | number)[]>;
  headers?: Record<string, string>;

  /** Objects are sent as JSON. */
  body?: unknown;
}

export class ConnectionError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'ConnectionError';
  }
}

export function connectionsConfigured(): boolean {
  return Boolean(process.env.DEVR_CONNECTIONS_URL && process.env.DEVR_APP_KEY);
}

async function call<T>(person: ConnectionPerson | null, method: string, path: string, body?: unknown): Promise<T> {
  const base = process.env.DEVR_CONNECTIONS_URL;
  const key = process.env.DEVR_APP_KEY;

  if (!base || !key) {
    throw new ConnectionError(
      'Connections work once the app is published with Devr.',
      503,
      'not_configured',
    );
  }

  const headers: Record<string, string> = { Authorization: `Bearer ${key}` };

  if (person) {
    headers['X-Devr-User'] = person.id;

    if (person.email) headers['X-Devr-User-Email'] = person.email;
    if (person.name) headers['X-Devr-User-Name'] = encodeURIComponent(person.name);
    if (person.role === 'admin') headers['X-Devr-User-Admin'] = '1';
  }

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(new URL(path, base.endsWith('/') ? base : `${base}/`), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  const fromTool = response.headers.get('X-Devr-Connection') === 'tool';
  const type = response.headers.get('Content-Type') ?? '';
  const data: unknown = type.includes('json') ? await response.json().catch(() => null) : await response.text();

  if (!response.ok) {
    const error = (data && typeof data === 'object' ? (data as { error?: unknown }).error : null) as
      | string
      | { message?: string }
      | null;
    const message = typeof error === 'string' ? error : (error?.message ?? `Request failed (${response.status})`);
    const code = fromTool ? 'tool_error' : String((data as { code?: string } | null)?.code ?? 'connection_error');

    throw new ConnectionError(message, response.status, code);
  }

  return data as T;
}

/** The connections API for one signed-in person (their own, plus the app's shared ones). */
export function connectionsFor(person: ConnectionPerson) {
  const tool = (provider: string) => encodeURIComponent(provider);

  return {
    list: async () => (await call<{ items: Connection[] }>(person, 'GET', '')).items,
    connect: (provider: string) =>
      call<{ connectLink: string; expiresAt: string }>(person, 'POST', `${tool(provider)}/session`),
    disconnect: (provider: string) => call<{ disconnected: number }>(person, 'DELETE', tool(provider)),
    request: <T = unknown>(provider: string, request: ConnectionRequest) =>
      call<T>(person, 'POST', `${tool(provider)}/request`, request),
  };
}

/** Shared connections only, for work no person started (scheduled jobs). */
export const sharedConnections = {
  request: <T = unknown>(provider: string, request: ConnectionRequest) =>
    call<T>(null, 'POST', `${encodeURIComponent(provider)}/request`, request),
};
