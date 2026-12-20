import { z } from 'zod';

/*
 * Connections: a built app works with the person's own tools (Google Sheets,
 * Slack, HubSpot, ...) after they click "Connect". The app declares what it
 * needs; Devr runs the sign-in through a connection service (Nango, a
 * separate service the workspace runs or uses in the cloud) and every call goes
 * through Devr, so tokens never reach the app, its code or the AI.
 *
 * Declared in studio.backend.json (front-end apps) or devr.json (apps with
 * their own server):
 *
 *   "connections": [
 *     { "provider": "google-sheet", "scopes": ["https://www.googleapis.com/auth/spreadsheets"], "mode": "per-person" }
 *   ]
 *
 * provider: an id from Nango's catalogue (https://nango.dev/api-integrations).
 * mode: "per-person" (each person connects their own account) or "shared"
 * (one account for the whole app, connected by an app admin).
 *
 * The app host enforces this (apphost/connections.mjs mirrors these rules).
 */

export const CONNECTIONS_FILE = 'devr.json';

export const CONNECTION_MODES = ['per-person', 'shared'] as const;

export type ConnectionMode = (typeof CONNECTION_MODES)[number];

/** Nango catalogue ids and integration keys: lowercase letters, digits and dashes. */
export const PROVIDER_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const providerId = z.string().regex(PROVIDER_ID, 'Use the provider id from Nango’s catalogue, like "google-sheet"');

export const connectionSpecSchema = z
  .object({
    provider: providerId,

    /** The integration's unique key in Nango, when it is not the provider id. */
    integration: providerId.optional(),

    /** What the app shows on its "Connect …" button, like "Google Sheets". */
    label: z.string().trim().min(1).max(60).optional(),
    scopes: z
      .array(
        z
          .string()
          .min(1)
          .max(300)
          .regex(/^[^\s,]+$/, 'One scope per entry, without spaces or commas'),
      )
      .max(50)
      .default([]),
    mode: z.enum(CONNECTION_MODES).default('per-person'),
  })
  .strict();

export const connectionsSchema = z
  .array(connectionSpecSchema)
  .max(20, 'At most 20 connections')
  .superRefine((items, ctx) => {
    const seen = new Set<string>();

    for (const [index, item] of items.entries()) {
      if (seen.has(item.provider)) {
        ctx.addIssue({
          code: 'custom',
          message: `"${item.provider}" is listed twice. Use one entry per tool.`,
          path: [index, 'provider'],
        });
      }

      seen.add(item.provider);
    }
  });

export type ConnectionSpec = z.infer<typeof connectionSpecSchema>;

/** devr.json: the manifest of an app with its own server. Other keys are kept for later use. */
export const manifestSchema = z
  .object({
    connections: connectionsSchema.default([]),
  })
  .passthrough();

export type AppManifest = z.infer<typeof manifestSchema>;

function describeIssue(file: string, issue: z.ZodIssue): string {
  return `${file}: ${issue.path.join('.') || 'file'}: ${issue.message}`;
}

/** Parses devr.json; returns readable errors instead of throwing. */
export function parseManifest(text: string): { manifest: AppManifest } | { error: string } {
  let raw: unknown;

  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { error: `${CONNECTIONS_FILE} is not valid JSON: ${(error as Error).message}` };
  }

  const parsed = manifestSchema.safeParse(raw);

  if (!parsed.success) {
    return { error: describeIssue(CONNECTIONS_FILE, parsed.error.issues[0]) };
  }

  return { manifest: parsed.data };
}

/*
 * Whose connection a call uses. Per-person: "<app>:<person>", so one person's
 * account never answers for another. Shared: "<app>:shared", one account for
 * the whole app. The app id comes from the address or the app key, never from
 * the request body, so one app can never name another app's connections.
 */
export function connectionOwner(appId: string, mode: ConnectionMode, userId: string | null | undefined): string {
  if (mode === 'shared') {
    return `${appId}:shared`;
  }

  if (!userId || userId === 'shared') {
    throw new Error('A per-person connection needs a signed-in person.');
  }

  return `${appId}:${userId}`;
}

/** "google-sheet" → "Google Sheet", for a button when the manifest has no label. */
export function connectionLabel(spec: Pick<ConnectionSpec, 'provider' | 'label'>): string {
  if (spec.label) {
    return spec.label;
  }

  return spec.provider
    .split(/[-_]/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ');
}

/* ---------- proxied requests ---------- */

export const PROXY_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

/** Headers an app may not set on a proxied call: Devr and Nango set these. */
const RESERVED_HEADERS =
  /^(authorization|cookie|host|connection-id|provider-config-key|base-url-override|content-length|transfer-encoding|connection|retries|decompress)$/i;

export interface ProxyRequestInput {
  method?: unknown;
  path?: unknown;
  query?: unknown;
  headers?: unknown;
  body?: unknown;
}

export interface ProxyPlan {
  method: (typeof PROXY_METHODS)[number];

  /** Path on the provider's API, without a leading slash, query string included. */
  path: string;
  headers: Record<string, string>;
  body?: string;
}

export class ProxyRequestError extends Error {}

/**
 * Checks what an app asked to call. Only a path on the provider's own API is
 * accepted (Nango adds the provider's address), never a full URL or a way
 * outside it.
 */
export function planProxyRequest(input: ProxyRequestInput): ProxyPlan {
  const method = typeof input.method === 'string' ? input.method.toUpperCase() : 'GET';

  if (!(PROXY_METHODS as readonly string[]).includes(method)) {
    throw new ProxyRequestError(`Use one of ${PROXY_METHODS.join(', ')}.`);
  }

  const raw = typeof input.path === 'string' ? input.path.trim() : '';

  if (!raw || raw.length > 2000) {
    throw new ProxyRequestError('Give the path on the tool’s API, like "/v4/spreadsheets/<id>".');
  }

  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//') || /[\s\\#]/.test(raw)) {
    throw new ProxyRequestError('Give only the path on the tool’s API, not a full address.');
  }

  const trimmed = raw.replace(/^\/+/, '');
  const mark = trimmed.indexOf('?');
  const pathPart = mark === -1 ? trimmed : trimmed.slice(0, mark);
  const inlineQuery = mark === -1 ? '' : trimmed.slice(mark + 1);

  if (pathPart.split('/').some((segment) => segment === '..' || segment === '.' || /%2e%2e|%2f|%5c/i.test(segment))) {
    throw new ProxyRequestError('That path is not allowed.');
  }

  const search = new URLSearchParams(inlineQuery);

  if (input.query !== undefined && input.query !== null) {
    if (typeof input.query !== 'object' || Array.isArray(input.query)) {
      throw new ProxyRequestError('query must be an object of names and values.');
    }

    for (const [name, value] of Object.entries(input.query as Record<string, unknown>)) {
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item !== undefined && item !== null) {
          search.append(name, String(item));
        }
      }
    }
  }

  const headers: Record<string, string> = {};

  if (input.headers !== undefined && input.headers !== null) {
    if (typeof input.headers !== 'object' || Array.isArray(input.headers)) {
      throw new ProxyRequestError('headers must be an object of names and values.');
    }

    for (const [name, value] of Object.entries(input.headers as Record<string, unknown>)) {
      if (!/^[A-Za-z0-9-]{1,64}$/.test(name) || RESERVED_HEADERS.test(name) || /^nango-/i.test(name)) {
        throw new ProxyRequestError(`The header "${name.slice(0, 64)}" can’t be set by the app.`);
      }

      if (typeof value !== 'string' || value.length > 2000 || /[\r\n]/.test(value)) {
        throw new ProxyRequestError(`The header "${name}" needs a short text value.`);
      }

      headers[name] = value;
    }
  }

  let body: string | undefined;

  if (input.body !== undefined && input.body !== null && method !== 'GET') {
    if (typeof input.body === 'string') {
      body = input.body;
    } else {
      body = JSON.stringify(input.body);

      if (!Object.keys(headers).some((name) => name.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json';
      }
    }
  }

  const query = search.toString();

  return { method: method as ProxyPlan['method'], path: query ? `${pathPart}?${query}` : pathPart, headers, body };
}
