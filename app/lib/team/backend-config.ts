import { z } from 'zod';
import { connectionsSchema } from './connections';

/*
 * studio.backend.json: the built-in backend of a generated app.
 *
 * {
 *   "roles": ["admin", "manager", "staff"],
 *   "admins": ["admin"],
 *   "signup": { "enabled": true, "role": "staff", "firstUserRole": "admin" },
 *   "collections": {
 *     "orders": {
 *       "fields": { "title": "string!", "amount": "number", "status": "string" },
 *       "rules": { "read": ["admin", "manager", "owner"], "create": ["users"],
 *                  "update": ["admin", "owner"], "delete": ["admin"] }
 *     }
 *   }
 * }
 *
 * Rule entries: "public" (anyone, signed in or not), "users" (any signed-in
 * user), "owner" (the user who created the record), or a role name.
 *
 * Optional Sign in with Devr (team members use their Devr account):
 *   "devr": { "enabled": true, "access": "team", "role": "staff", "roles": { "admin": "admin" }, "only": false }
 *
 * Optional file storage (apphost/files.mjs):
 *   "files": { "read": ["admin", "owner"], "upload": ["users"], "delete": ["admin", "owner"],
 *              "public": true, "maxMB": 10, "types": ["image/*", "application/pdf"] }
 * Optional connections to people's own tools (app/lib/team/connections.ts):
 *   "connections": [{ "provider": "google-sheet", "scopes": [...], "mode": "per-person" }]
 * The app host enforces these on every request (apphost/backend.mjs, apphost/connections.mjs).
 */

export const BACKEND_FILE = 'studio.backend.json';

export const FIELD_TYPES = ['string', 'text', 'number', 'boolean', 'date', 'email', 'json'] as const;

const name = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, digits and _ (start with a letter)');
const fieldName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/, 'Field names use letters, digits and _');

const fieldType = z
  .string()
  .regex(new RegExp(`^(${FIELD_TYPES.join('|')})!?$`), `Field types: ${FIELD_TYPES.join(', ')} (add ! for required)`);

const ruleList = z.array(z.string().min(1).max(40)).max(20);

export const backendConfigSchema = z
  .object({
    roles: z.array(name).min(1).max(20),
    admins: z.array(name).max(20).optional(),
    signup: z
      .object({
        enabled: z.boolean().default(true),
        role: name.optional(),
        firstUserRole: name.optional(),
      })
      .default({ enabled: true }),
    collections: z
      .record(
        name,
        z.object({
          fields: z.record(fieldName, fieldType).optional(),
          rules: z.object({
            read: ruleList.default([]),
            create: ruleList.default([]),
            update: ruleList.default([]),
            delete: ruleList.default([]),
          }),
        }),
      )
      .refine((value) => Object.keys(value).length <= 50, 'At most 50 collections'),
    devr: z
      .object({
        enabled: z.boolean().default(true),

        // Prod: "team" = every Devr member, "project" = only people with access to the project.
        access: z.enum(['team', 'project']).default('team'),
        role: name.optional(),

        // Devr role (admin, member) → app role for people signing in the first time.
        roles: z.object({ admin: name.optional(), member: name.optional() }).optional(),

        // Turn off email and password: only Devr sign-in.
        only: z.boolean().default(false),
      })
      .optional(),
    files: z
      .object({
        read: ruleList.default(['owner']),
        upload: ruleList.default(['users']),
        delete: ruleList.default(['owner']),
        public: z.boolean().default(true),
        maxMB: z.number().int().min(1).max(25).default(10),
        types: z
          .array(
            z.string().regex(/^[a-z0-9.+-]+\/([a-z0-9.+-]+|\*)$/, 'File types look like image/* or application/pdf'),
          )
          .max(30)
          .optional(),
      })
      .optional(),
    connections: connectionsSchema.optional(),
  })
  .superRefine((config, ctx) => {
    const roles = new Set(config.roles);
    const special = new Set(['public', 'users', 'owner']);

    if (new Set(config.roles).size !== config.roles.length) {
      ctx.addIssue({ code: 'custom', message: 'Roles must be unique', path: ['roles'] });
    }

    for (const [index, role] of (config.admins ?? []).entries()) {
      if (!roles.has(role)) {
        ctx.addIssue({ code: 'custom', message: `Unknown role "${role}" in admins`, path: ['admins', index] });
      }
    }

    for (const key of ['role', 'firstUserRole'] as const) {
      const role = config.signup[key];

      if (role && !roles.has(role)) {
        ctx.addIssue({ code: 'custom', message: `Unknown role "${role}" in signup.${key}`, path: ['signup', key] });
      }
    }

    for (const [key, role] of [
      ['role', config.devr?.role],
      ['roles.admin', config.devr?.roles?.admin],
      ['roles.member', config.devr?.roles?.member],
    ] as const) {
      if (role && !roles.has(role)) {
        ctx.addIssue({ code: 'custom', message: `Unknown role "${role}" in devr.${key}`, path: ['devr'] });
      }
    }

    for (const op of ['read', 'upload', 'delete'] as const) {
      for (const entry of config.files?.[op] ?? []) {
        if (!special.has(entry) && !roles.has(entry)) {
          ctx.addIssue({
            code: 'custom',
            message: `Unknown rule "${entry}" in files.${op}. Use public, users, owner or a role.`,
            path: ['files', op],
          });
        }
      }
    }

    for (const [collection, spec] of Object.entries(config.collections)) {
      for (const op of ['read', 'create', 'update', 'delete'] as const) {
        for (const entry of spec.rules[op]) {
          if (!special.has(entry) && !roles.has(entry)) {
            ctx.addIssue({
              code: 'custom',
              message: `Unknown rule "${entry}" in ${collection}.rules.${op}. Use public, users, owner or a role.`,
              path: ['collections', collection, 'rules', op],
            });
          }
        }
      }
    }
  });

export type BackendConfig = z.infer<typeof backendConfigSchema>;

/** Parses the file text; returns readable errors instead of throwing. */
export function parseBackendConfig(text: string): { config: BackendConfig } | { error: string } {
  let raw: unknown;

  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { error: `studio.backend.json is not valid JSON: ${(error as Error).message}` };
  }

  const parsed = backendConfigSchema.safeParse(raw);

  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { error: `studio.backend.json: ${issue.path.join('.') || 'file'}: ${issue.message}` };
  }

  return { config: parsed.data };
}

/* ---------- client SDK written into the project ---------- */

export function sdkSource(apiUrl: string, studioUrl = ''): string {
  return `// Managed by Devr. Do not edit: it is rewritten whenever studio.backend.json changes.
// Published apps call their own backend; the Studio preview calls the app's Dev backend.
const DEV_API = ${JSON.stringify(apiUrl)};
const hosted = typeof window !== 'undefined' && window.__STUDIO__;
const API = hosted ? new URL('_api/', document.baseURI).href : DEV_API;
const TOKEN_KEY = 'studio.session:' + API;
const listeners = new Set();
let current;

// In the Studio's in-browser preview the browser never hands a pop-up back to the page that opened it,
// so there the pop-up is opened at its final address and its closing can't be seen.
const detachedPopups =
  typeof window !== 'undefined' && window !== window.top && location.hostname.endsWith('.webcontainer-api.io');

export class StudioError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'StudioError';
    this.status = status;
    this.code = code;
  }
}

function token() {
  try {
    return hosted ? null : localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

async function request(method, path, body, raw) {
  const headers = { 'X-Studio': '1' };
  const bearer = token();

  if (raw) headers['Content-Type'] = raw.type || 'application/octet-stream';
  else if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (bearer) headers.Authorization = 'Bearer ' + bearer;

  const response = await fetch(API + path, {
    method,
    headers,
    body: raw || (body === undefined ? undefined : JSON.stringify(body)),
    credentials: hosted ? 'same-origin' : 'omit',
  });
  const data = response.status === 204 ? null : await response.json().catch(() => null);

  if (!response.ok) {
    if (response.status === 401 && current) setSession(null);
    throw new StudioError((data && data.error) || response.statusText, response.status, data && data.code);
  }

  return data;
}

function setSession(data) {
  current = data ? data.user : null;

  try {
    if (!hosted) {
      if (data && data.token) localStorage.setItem(TOKEN_KEY, data.token);
      if (!data) localStorage.removeItem(TOKEN_KEY);
    }
  } catch {}

  listeners.forEach((listener) => listener(current));
}

// Sign in with Devr: team members sign in with their Devr account.
const STUDIO = ${JSON.stringify(studioUrl)};
const STATE_KEY = 'studio.devr:' + API;

function randomHex(bytes) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (value) => value.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
}

// Which app this is: the app host says so on its pages; in the preview, read it from the Dev API address
// (https://<app>--dev.<domain>/_api/ with its own address, <host>/_dev/<app>/_api/ on a shared origin).
function appTarget() {
  if (hosted && window.__STUDIO__.app) return { app: window.__STUDIO__.app, env: window.__STUDIO__.env === 'dev' ? 'dev' : 'prod' };
  const url = new URL(API);
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length >= 2) return { app: parts[parts.length - 2], env: parts[0] === '_dev' ? 'dev' : 'prod' };
  const label = url.hostname.split('.')[0];
  return label.endsWith('--dev') ? { app: label.slice(0, -5), env: 'dev' } : { app: label, env: 'prod' };
}

function signinUrl(params) {
  const query = new URLSearchParams({ ...appTarget(), ...params });
  return STUDIO + '/app-signin?' + query.toString();
}

// Back from Devr on a published app: the address ends in #devr_code=...&state=...
async function finishDevr() {
  if (typeof window === 'undefined' || !hosted || !location.hash.includes('devr_code=')) return;

  const params = new URLSearchParams(location.hash.slice(1));
  const code = params.get('devr_code');
  const state = params.get('state');
  let expected = null;

  try {
    expected = sessionStorage.getItem(STATE_KEY);
    sessionStorage.removeItem(STATE_KEY);
  } catch {}

  params.delete('devr_code');
  params.delete('state');
  const rest = params.toString();
  history.replaceState(history.state, '', location.pathname + location.search + (rest ? '#' + rest : ''));

  // Only finish a sign-in this browser started.
  if (!code || !state || state !== expected) return;

  try {
    setSession(await request('POST', 'auth/devr', { code }));
  } catch (error) {
    console.warn('Sign in with Devr failed:', error.message);
  }
}

const devrReady = finishDevr();

export const auth = {
  async signUp({ email, password, name }) {
    const data = await request('POST', 'auth/signup', { email, password, name });
    setSession(data);
    return data.user;
  },
  async signIn({ email, password }) {
    const data = await request('POST', 'auth/signin', { email, password });
    setSession(data);
    return data.user;
  },
  async signOut() {
    try {
      await request('POST', 'auth/signout');
    } finally {
      setSession(null);
    }
  },
  async signInWithDevr() {
    if (!STUDIO) throw new StudioError('Sign in with Devr is not available here.', 400, 'devr_unavailable');

    if (hosted) {
      const state = randomHex(16);
      sessionStorage.setItem(STATE_KEY, state);
      location.assign(signinUrl({ state, return: location.href.split('#')[0] }));
      return new Promise(() => {}); // the page is leaving for Devr
    }

    // Studio preview: approve in a popup, then collect the session with a secret only this page knows.
    const popup = detachedPopups ? null : window.open('', 'devr-signin', 'width=480,height=680');
    if (!popup && !detachedPopups) {
      throw new StudioError('Allow pop-ups for this page to sign in with Devr.', 400, 'popup_blocked');
    }

    const verifier = randomHex(32);
    const signinPage = signinUrl({ challenge: await sha256Hex(verifier) });
    if (popup) popup.location.href = signinPage;
    else window.open(signinPage, 'devr-signin', 'width=480,height=680');

    const deadline = Date.now() + 5 * 60 * 1000;
    let closedChecks = 0;

    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1500));

      try {
        const data = await request('POST', 'auth/devr', { verifier });
        setSession(data);
        try { popup?.close(); } catch {}
        return data.user;
      } catch (error) {
        if (error.code !== 'pending') throw error;
        if (popup?.closed && ++closedChecks > 1) throw new StudioError('Sign-in was cancelled.', 400, 'cancelled');
      }
    }

    throw new StudioError('Sign-in took too long. Try again.', 408, 'timeout');
  },
  async user() {
    await devrReady;
    if (current !== undefined) return current;

    try {
      current = (await request('GET', 'auth/me')).user;
    } catch (error) {
      if (error.status === 401) current = null;
      else throw error;
    }

    return current;
  },
  async changePassword(currentPassword, newPassword) {
    await request('POST', 'auth/password', { currentPassword, newPassword });
  },
  onChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  hasRole(user, ...roles) {
    return Boolean(user && roles.includes(user.role));
  },
};

function query(options = {}) {
  const params = new URLSearchParams();
  if (options.where) params.set('where', JSON.stringify(options.where));
  if (options.sort) params.set('sort', options.sort);
  if (options.limit) params.set('limit', String(options.limit));
  if (options.offset) params.set('offset', String(options.offset));
  const text = params.toString();
  return text ? '?' + text : '';
}

export function collection(name) {
  const base = 'data/' + encodeURIComponent(name);

  return {
    list: (options) => request('GET', base + query(options)),
    get: (id) => request('GET', base + '/' + encodeURIComponent(id)),
    create: (values) => request('POST', base, values),
    update: (id, values) => request('PATCH', base + '/' + encodeURIComponent(id), values),
    remove: (id) => request('DELETE', base + '/' + encodeURIComponent(id)),
  };
}

export const db = { collection };

// File storage: uploads go to the app's own storage; private links last about an hour.
export const files = {
  upload(file, options = {}) {
    const name = options.name || file.name || 'file';
    return request('POST', 'files?name=' + encodeURIComponent(name) + (options.public ? '&public=1' : ''), undefined, file);
  },
  list: (options = {}) => request('GET', 'files' + query({ limit: options.limit, offset: options.offset })),
  get: (id) => request('GET', 'files/' + encodeURIComponent(id)),
  remove: (id) => request('DELETE', 'files/' + encodeURIComponent(id)),
};

export const users = {
  list: () => request('GET', 'users'),
  update: (id, values) => request('PATCH', 'users/' + encodeURIComponent(id), values),
  remove: (id) => request('DELETE', 'users/' + encodeURIComponent(id)),
};

// Connectors: outside services called through the app host, which adds the project's key.
const CONNECT = API.replace(/_api\\/$/, '_connect/');

export async function connect(service, path = '', options = {}) {
  const headers = { 'X-Studio': '1', ...(options.headers || {}) };
  const bearer = token();
  let body = options.body;

  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  if (body !== undefined && typeof body !== 'string' && !(body instanceof URLSearchParams)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }

  const response = await fetch(CONNECT + service + (path ? '/' + String(path).replace(/^\\/+/, '') : ''), {
    method: options.method || (body === undefined ? 'GET' : 'POST'),
    headers,
    body,
    credentials: hosted ? 'same-origin' : 'omit',
  });

  if (!response.ok) {
    const data = await response.clone().json().catch(() => null);
    const message = data && (typeof data.error === 'string' ? data.error : data.error && data.error.message);
    throw new StudioError(message || response.statusText, response.status, data && data.code);
  }

  return response;
}

// Connections: people's own tools (Google Sheets, Slack, ...). Devr keeps every token; this page never sees one.
const CONNECTIONS = API.replace(/_api\\/$/, '_connections/');

async function connectionCall(method, path, body) {
  const headers = { 'X-Studio': '1' };
  const bearer = token();

  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(CONNECTIONS + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: hosted ? 'same-origin' : 'omit',
  });
  const fromTool = response.headers.get('X-Devr-Connection') === 'tool';
  const type = response.headers.get('Content-Type') || '';
  const data = response.status === 204 ? null : type.includes('json') ? await response.json().catch(() => null) : await response.text();

  if (!response.ok) {
    const message =
      data && typeof data === 'object'
        ? (typeof data.error === 'string' ? data.error : data.error && data.error.message) || data.message
        : typeof data === 'string' && data.length < 300 ? data : '';
    throw new StudioError(message || response.statusText, response.status, fromTool ? 'tool_error' : data && data.code);
  }

  return data;
}

async function connectionStatus(provider) {
  const data = await connectionCall('GET', '');
  return data.items.find((item) => item.provider === provider) || null;
}

export const connections = {
  async list() {
    return (await connectionCall('GET', '')).items;
  },
  status: connectionStatus,
  async connect(provider) {
    // Opened right away, while the click still counts, so pop-up blockers allow it.
    const popup = detachedPopups ? null : window.open('', 'devr-connect', 'width=520,height=720');
    if (!popup && !detachedPopups) throw new StudioError('Allow pop-ups for this page to connect.', 400, 'popup_blocked');

    let session;

    try {
      session = await connectionCall('POST', encodeURIComponent(provider) + '/session');
    } catch (error) {
      try { popup?.close(); } catch {}
      throw error;
    }

    if (popup) popup.location.href = session.connectLink;
    else window.open(session.connectLink, 'devr-connect', 'width=520,height=720');

    const deadline = Date.now() + 10 * 60 * 1000;
    let closedChecks = 0;

    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const item = await connectionStatus(provider).catch(() => null);

      if (item && item.connected) {
        try { popup?.close(); } catch {}
        return item;
      }

      if (popup?.closed && ++closedChecks > 2) throw new StudioError('Connecting was cancelled.', 400, 'cancelled');
    }

    throw new StudioError('Connecting took too long. Try again.', 408, 'timeout');
  },
  async disconnect(provider) {
    await connectionCall('DELETE', encodeURIComponent(provider));
  },
  request(provider, options = {}) {
    return connectionCall('POST', encodeURIComponent(provider) + '/request', {
      method: options.method || 'GET',
      path: options.path,
      query: options.query,
      headers: options.headers,
      body: options.body,
    });
  },
};

export const devr = { auth, db, files, users, connections };
`;
}

export const SDK_TYPES = `// Managed by Devr. Do not edit.
export interface StudioUser {
  id: string;
  email: string;
  name: string;
  role: string;
  createdAt: string;
}

export declare class StudioError extends Error {
  status: number;
  code?: string;
}

export type StudioRecord<T = Record<string, unknown>> = T & {
  id: string;
  ownerId: string | null;
  createdAt: string;
  updatedAt: string;
};

export interface ListOptions {
  where?: Record<string, unknown>;
  sort?: string;
  limit?: number;
  offset?: number;
}

export declare const auth: {
  signUp(input: { email: string; password: string; name?: string }): Promise<StudioUser>;
  signIn(input: { email: string; password: string }): Promise<StudioUser>;
  signOut(): Promise<void>;
  /** Team members sign in with their Devr account (needs "devr" in studio.backend.json). */
  signInWithDevr(): Promise<StudioUser>;
  user(): Promise<StudioUser | null>;
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
  onChange(listener: (user: StudioUser | null) => void): () => void;
  hasRole(user: StudioUser | null | undefined, ...roles: string[]): boolean;
};

export interface Collection<T = Record<string, unknown>> {
  list(options?: ListOptions): Promise<{ items: StudioRecord<T>[]; total: number }>;
  get(id: string): Promise<StudioRecord<T>>;
  create(values: Partial<T>): Promise<StudioRecord<T>>;
  update(id: string, values: Partial<T>): Promise<StudioRecord<T>>;
  remove(id: string): Promise<void>;
}

export declare function collection<T = Record<string, unknown>>(name: string): Collection<T>;

export declare const db: { collection: typeof collection };

export interface StudioFile {
  id: string;
  name: string;
  type: string;
  size: number;
  public: boolean;
  ownerId: string | null;
  createdAt: string;
  /** Public files: a permanent link. Private files: a signed link valid for about an hour. */
  url: string;
}

export declare const files: {
  upload(file: Blob | File, options?: { name?: string; public?: boolean }): Promise<StudioFile>;
  list(options?: { limit?: number; offset?: number }): Promise<{ items: StudioFile[]; total: number }>;
  get(id: string): Promise<StudioFile>;
  remove(id: string): Promise<void>;
};

export interface ConnectOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  /** Objects are sent as JSON; use URLSearchParams for form bodies (Stripe). */
  body?: unknown;
}

/** Calls an outside service through the app host; resolves to the raw Response. */
export declare function connect(
  service: 'stripe' | 'resend' | 'openai' | 'anthropic' | 'slack',
  path?: string,
  options?: ConnectOptions,
): Promise<Response>;

export interface Connection {
  /** The Nango catalogue id from the manifest, like "google-sheet". */
  provider: string;
  /** For the "Connect …" button, like "Google Sheets". */
  label: string;
  mode: 'per-person' | 'shared';
  connected: boolean;
  connectedAt: string | null;
  /** The tool reports a problem (for example access was removed): connect again. */
  broken: boolean;
  /** False until a Devr admin sets up connections (or this tool) in Nango. */
  available: boolean;
  /** This person may connect and disconnect it (shared connections: app admins only). */
  canManage: boolean;
}

export interface ConnectionRequest {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path on the tool's own API, like "/v4/spreadsheets/<id>/values/Sheet1!A1:D50". */
  path: string;
  query?: Record<string, string | number | boolean | (string | number)[]>;
  headers?: Record<string, string>;
  /** Objects are sent as JSON. */
  body?: unknown;
}

/** People's own tools, connected through Devr (needs "connections" in studio.backend.json). */
export declare const connections: {
  list(): Promise<Connection[]>;
  status(provider: string): Promise<Connection | null>;
  /** Opens the tool's sign-in in a pop-up and resolves once it is connected. */
  connect(provider: string): Promise<Connection>;
  disconnect(provider: string): Promise<void>;
  /** Calls the tool's API as the connected account; resolves to its JSON (or text). Errors from the tool have code "tool_error". */
  request<T = any>(provider: string, request: ConnectionRequest): Promise<T>;
};

export declare const devr: {
  auth: typeof auth;
  db: typeof db;
  files: typeof files;
  users: typeof users;
  connections: typeof connections;
};

export declare const users: {
  list(): Promise<{ items: (StudioUser & { disabled: boolean; lastLoginAt: string | null })[] }>;
  update(id: string, values: { role?: string; disabled?: boolean; name?: string }): Promise<StudioUser>;
  remove(id: string): Promise<void>;
};
`;
