import crypto from 'node:crypto';
import { allow, decryptSecret } from './connectors.mjs';
import { ConnectionError, createNango } from './nango.mjs';
import { HttpError, isAdmin } from './rules.mjs';

/*
 * Connections to people's own tools (Google Sheets, Slack, ...), declared in
 * the app's manifest ("connections" in studio.backend.json, or devr.json
 * for apps with their own server). Mirrors app/lib/team/connections.ts.
 *
 *   From the app's pages:  <mount>_connections/...   (signed in to the app)
 *   From the app's server: /_connections/...          (Authorization: Bearer <DEVR_APP_KEY>,
 *                                                     X-Devr-User: <the app's id for the person>)
 *
 *   GET    ''                     the app's connections and whether each is connected
 *   POST   <provider>/session     start connecting: { connectLink, expiresAt }
 *   POST   <provider>/request     { method, path, query, headers, body } → the tool's answer
 *   DELETE <provider>             disconnect
 *
 * Whose connection: "<app>:<person>" (per-person) or "<app>:shared". The app
 * comes from the address or the app key, the person from the session (or the
 * app's own server), never from the request body; so app A never reaches app
 * B's connections and one person never reaches another's. Shared connections
 * are connected and disconnected by app admins only. Tokens stay in Nango.
 */

const MAX_BODY = 1024 * 1024;
const PER_APP = 300;
const PER_PERSON = 60;
const INTEGRATIONS_TTL_MS = 60_000;
const SETTINGS_TTL_MS = 30_000;
const PROVIDER_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const USER_ID = /^[A-Za-z0-9_.@-]{1,200}$/;
const NANGO_KEYS = ['NANGO_SERVER_URL', 'NANGO_SECRET_KEY', 'NANGO_CONNECT_URL'];

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Studio',
  'Access-Control-Max-Age': '600',
};

/* ---------- pure rules ---------- */

export function connectionOwner(appId, mode, userId) {
  if (mode === 'shared') {
    return `${appId}:shared`;
  }

  if (!userId || userId === 'shared') {
    throw new HttpError(401, 'Sign in to use this.', 'sign_in_required');
  }

  return `${appId}:${userId}`;
}

export function connectionLabel(spec) {
  return (
    spec.label ||
    spec.provider
      .split(/[-_]/)
      .filter(Boolean)
      .map((word) => word[0].toUpperCase() + word.slice(1))
      .join(' ')
  );
}

/** The declared connections, re-checked (the Studio validated them when they were saved). */
export function declaredConnections(config) {
  const list = Array.isArray(config?.connections) ? config.connections : [];

  return list
    .filter((item) => item && PROVIDER_ID.test(item.provider ?? ''))
    .map((item) => ({
      provider: item.provider,
      integration: PROVIDER_ID.test(item.integration ?? '') ? item.integration : undefined,
      label: typeof item.label === 'string' ? item.label.slice(0, 60) : undefined,
      scopes: Array.isArray(item.scopes) ? item.scopes.filter((scope) => typeof scope === 'string').slice(0, 50) : [],
      mode: item.mode === 'shared' ? 'shared' : 'per-person',
    }));
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

const RESERVED_HEADERS =
  /^(authorization|cookie|host|connection-id|provider-config-key|base-url-override|content-length|transfer-encoding|connection|retries|decompress)$/i;

/** Same checks as planProxyRequest in app/lib/team/connections.ts: only a path on the tool's own API. */
export function planProxyRequest(input = {}) {
  const method = typeof input.method === 'string' ? input.method.toUpperCase() : 'GET';

  if (!METHODS.includes(method)) {
    throw new HttpError(400, `Use one of ${METHODS.join(', ')}.`, 'invalid');
  }

  const raw = typeof input.path === 'string' ? input.path.trim() : '';

  if (!raw || raw.length > 2000) {
    throw new HttpError(400, 'Give the path on the tool’s API, like "/v4/spreadsheets/<id>".', 'invalid');
  }

  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//') || /[\s\\#]/.test(raw)) {
    throw new HttpError(400, 'Give only the path on the tool’s API, not a full address.', 'invalid');
  }

  const trimmed = raw.replace(/^\/+/, '');
  const mark = trimmed.indexOf('?');
  const pathPart = mark === -1 ? trimmed : trimmed.slice(0, mark);
  const search = new URLSearchParams(mark === -1 ? '' : trimmed.slice(mark + 1));

  if (pathPart.split('/').some((segment) => segment === '..' || segment === '.' || /%2e%2e|%2f|%5c/i.test(segment))) {
    throw new HttpError(400, 'That path is not allowed.', 'invalid');
  }

  if (input.query !== undefined && input.query !== null) {
    if (typeof input.query !== 'object' || Array.isArray(input.query)) {
      throw new HttpError(400, 'query must be an object of names and values.', 'invalid');
    }

    for (const [name, value] of Object.entries(input.query)) {
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item !== undefined && item !== null) {
          search.append(name, String(item));
        }
      }
    }
  }

  const headers = {};

  if (input.headers !== undefined && input.headers !== null) {
    if (typeof input.headers !== 'object' || Array.isArray(input.headers)) {
      throw new HttpError(400, 'headers must be an object of names and values.', 'invalid');
    }

    for (const [name, value] of Object.entries(input.headers)) {
      if (!/^[A-Za-z0-9-]{1,64}$/.test(name) || RESERVED_HEADERS.test(name) || /^nango-/i.test(name)) {
        throw new HttpError(400, `The header "${name.slice(0, 64)}" can’t be set by the app.`, 'invalid');
      }

      if (typeof value !== 'string' || value.length > 2000 || /[\r\n]/.test(value)) {
        throw new HttpError(400, `The header "${name}" needs a short text value.`, 'invalid');
      }

      headers[name] = value;
    }
  }

  let body;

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

  return { method, path: query ? `${pathPart}?${query}` : pathPart, headers, body };
}

/* ---------- app keys (apps with their own server) ---------- */

/** Mirrors app/lib/.server/connections/app-key.ts. */
export function verifyAppKey(key, masterKeys) {
  const parts = String(key ?? '').split('.');

  if (parts.length !== 4 || parts[0] !== 'syk1' || (parts[2] !== 'dev' && parts[2] !== 'prod')) {
    return null;
  }

  const [, appId, env, given] = parts;

  if (!/^[0-9a-f-]{36}$/i.test(appId)) {
    return null;
  }

  for (const masterKey of masterKeys) {
    if (!masterKey || masterKey.length < 32) {
      continue;
    }

    const expected = crypto
      .createHmac('sha256', masterKey)
      .update(`devr-app-key:v1:${appId}:${env}`)
      .digest('base64url');

    if (expected.length === given.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given))) {
      return { appId, env };
    }
  }

  return null;
}

/* ---------- the service ---------- */

/**
 * @param deps.provider () => Promise<provider> (apphost/nango.mjs); may throw not_configured
 * @param deps.store { seen, forget, audit } (sqlConnectionStore below)
 */
export function createConnectionService({ provider: getProvider, store, now = Date.now }) {
  let integrations = null;

  async function integrationFor(provider, spec) {
    if (!integrations || integrations.expires <= now()) {
      integrations = { list: await provider.listIntegrations(), expires: now() + INTEGRATIONS_TTL_MS };
    }

    const wanted = spec.integration ?? spec.provider;

    const found =
      integrations.list.find((item) => item.key === wanted) ??
      (spec.integration ? undefined : integrations.list.find((item) => item.provider === spec.provider));

    if (!found) {
      integrations = null;
      throw new HttpError(
        424,
        `${connectionLabel(spec)} is not set up for connecting yet. Ask a Devr admin to add it under Integrations in Nango (${wanted}).`,
        'integration_missing',
      );
    }

    return found.key;
  }

  function specFor(app, providerId) {
    const spec = app.specs.find((item) => item.provider === providerId);

    if (!spec) {
      throw new HttpError(
        404,
        `This app does not list "${String(providerId).slice(0, 64)}" in its connections.`,
        'unknown_connection',
      );
    }

    return spec;
  }

  function requirePerson(actor) {
    if (!actor.userId && !actor.server) {
      throw new HttpError(401, 'Sign in to use this.', 'sign_in_required');
    }
  }

  function requireManager(spec, actor) {
    requirePerson(actor);

    if (spec.mode === 'shared' && !actor.isAdmin) {
      throw new HttpError(403, 'Only an admin of this app can connect or disconnect the shared account.', 'forbidden');
    }
  }

  async function auditFor(app, actor, action, spec, detail = {}) {
    await store.audit({
      email: actor.email || (actor.server ? 'app server' : 'app user'),
      action,
      target: `${connectionLabel(spec)} (${spec.mode}, ${app.env === 'dev' ? 'Dev' : 'Prod'})`,
      detail: { appId: app.appId, provider: spec.provider, mode: spec.mode, person: actor.userId ?? null, ...detail },
    });
  }

  return {
    /** The app's connections for this person: what is connected, and what they may change. */
    async list(app, actor) {
      requirePerson(actor);

      let provider = null;

      try {
        provider = await getProvider();
      } catch (error) {
        if (error?.code !== 'not_configured') {
          throw error;
        }
      }

      const items = [];

      for (const spec of app.specs) {
        const item = {
          provider: spec.provider,
          label: connectionLabel(spec),
          mode: spec.mode,
          connected: false,
          connectedAt: null,
          broken: false,
          available: Boolean(provider),
          canManage: spec.mode !== 'shared' || Boolean(actor.isAdmin),
        };

        if (provider && (spec.mode === 'shared' || actor.userId)) {
          try {
            const owner = connectionOwner(app.appId, spec.mode, actor.userId);
            const integration = await integrationFor(provider, spec);
            const [connection] = await provider.listConnections(owner, integration);

            if (connection) {
              item.connected = true;
              item.connectedAt = connection.createdAt || null;
              item.broken = connection.broken;

              // The first time Devr sees a connection, it goes in the security activity.
              if (await store.seen({ app, owner, integration, connectionId: connection.id })) {
                await auditFor(app, actor, 'app.connection_connect', spec);
              }
            }
          } catch (error) {
            if (error?.code !== 'integration_missing') {
              throw error;
            }

            item.available = false;
          }
        }

        items.push(item);
      }

      return { configured: Boolean(provider), items };
    },

    async startSession(app, actor, providerId) {
      const spec = specFor(app, providerId);
      requireManager(spec, actor);

      const provider = await getProvider();
      const integration = await integrationFor(provider, spec);
      const owner = connectionOwner(app.appId, spec.mode, actor.userId);

      return provider.createConnectSession({
        owner,
        appId: app.appId,
        integration,
        scopes: spec.scopes,
        person: spec.mode === 'shared' ? {} : { email: actor.email, name: actor.name },
      });
    },

    /** One call to the tool's API as the right account. Resolves to the raw Response. */
    async request(app, actor, providerId, input) {
      const spec = specFor(app, providerId);
      requirePerson(actor);

      const plan = planProxyRequest(input);
      const provider = await getProvider();
      const integration = await integrationFor(provider, spec);
      const owner = connectionOwner(app.appId, spec.mode, actor.userId);
      const [connection] = await provider.listConnections(owner, integration);

      if (!connection) {
        throw new HttpError(
          409,
          spec.mode === 'shared'
            ? `${connectionLabel(spec)} is not connected yet. An admin of this app connects it once for everyone.`
            : `Connect ${connectionLabel(spec)} first.`,
          'not_connected',
        );
      }

      return provider.proxy({ ...plan, connectionId: connection.id, integration });
    },

    async disconnect(app, actor, providerId) {
      const spec = specFor(app, providerId);
      requireManager(spec, actor);

      const provider = await getProvider();
      const integration = await integrationFor(provider, spec);
      const owner = connectionOwner(app.appId, spec.mode, actor.userId);
      const connections = await provider.listConnections(owner, integration);

      for (const connection of connections) {
        await provider.deleteConnection(connection.id, integration);
        await store.forget({ app, owner, integration, connectionId: connection.id });
      }

      if (connections.length) {
        await auditFor(app, actor, 'app.connection_disconnect', spec);
      }

      return { disconnected: connections.length };
    },
  };
}

/* ---------- storage and settings ---------- */

export function sqlConnectionStore(sql) {
  const ignoreMissing = (error) => {
    if (error?.code === '42P01') {
      return [];
    }

    throw error;
  };

  return {
    async seen({ app, owner, integration, connectionId }) {
      const rows = await sql`
        insert into app_connections (app_id, owner_key, integration, connection_id, env)
        values (${app.appId}, ${owner}, ${integration}, ${connectionId}, ${app.env})
        on conflict do nothing
        returning connection_id`.catch(ignoreMissing);

      return rows.length > 0;
    },
    async forget({ app, owner, integration, connectionId }) {
      await sql`
        delete from app_connections
        where app_id = ${app.appId} and owner_key = ${owner} and integration = ${integration}
          and connection_id = ${connectionId}`.catch(ignoreMissing);
    },
    async audit({ email, action, target, detail }) {
      await sql`
        insert into team_audit (actor_email, action, target, detail)
        values (${email}, ${action}, ${target}, ${sql.json(detail)})`.catch(() => undefined);
    },
  };
}

/**
 * Nango's address and key: the app host's own environment wins, else the
 * Workspace keys an admin saved in Devr (same encryption as the Studio).
 * Saved keys belong to an organization, so they are cached per organization
 * (scopeKey: the organization the current request runs in).
 */
export function nangoSettingsLoader(
  sql,
  { masterKey, previousKey = '', env = process.env, now = Date.now, scopeKey = () => '' },
) {
  const caches = new Map(); // organization -> { value, expires }

  return async function load() {
    const scope = String(scopeKey() ?? '');
    const cache = caches.get(scope);

    if (cache && cache.expires > now()) {
      return cache.value;
    }

    const value = {};

    for (const name of NANGO_KEYS) {
      if (env[name]) {
        value[name] = env[name];
      }
    }

    const missing = NANGO_KEYS.filter((name) => !value[name]);

    if (missing.length && masterKey) {
      const rows = await sql`
        select name, value_encrypted from workspace_settings where name in ${sql(missing)}`.catch(() => []);

      for (const row of rows) {
        const context = `workspace:${row.name}`;

        try {
          value[row.name] = await decryptSecret(masterKey, row.value_encrypted, context).catch((error) => {
            if (!previousKey) {
              throw error;
            }

            return decryptSecret(previousKey, row.value_encrypted, context);
          });
        } catch {
          console.warn(`Workspace key ${row.name} could not be read on the app host`);
        }
      }
    }

    if (caches.size > 1000) {
      caches.clear();
    }

    caches.set(scope, { value, expires: now() + SETTINGS_TTL_MS });

    return value;
  };
}

/* ---------- HTTP ---------- */

function json(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...CORS,
  });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];

  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;

    if (size > MAX_BODY) {
      throw new HttpError(413, 'Request body is too large (max 1 MB).', 'too_large');
    }

    chunks.push(chunk);
  }

  if (!size) {
    return {};
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf-8'));
  } catch {
    throw new HttpError(400, 'Send a JSON body.', 'invalid');
  }
}

const PASS_HEADERS = ['content-type', 'content-disposition', 'etag', 'last-modified', 'retry-after'];

async function sendToolResponse(res, upstream) {
  const headers = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Devr-Connection': 'tool',
    ...CORS,
  };

  for (const name of PASS_HEADERS) {
    const value = upstream.headers.get(name);

    if (value) {
      headers[name] = value;
    }
  }

  headers['Access-Control-Expose-Headers'] = 'X-Devr-Connection';
  res.writeHead(upstream.status, headers);

  if (!upstream.body) {
    return res.end();
  }

  for await (const chunk of upstream.body) {
    res.write(chunk);
  }

  return res.end();
}

async function dispatch(service, req, res, app, actor, rest) {
  const parts = rest
    .split('/')
    .filter(Boolean)
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });

  if (parts.length === 0 && req.method === 'GET') {
    return json(res, 200, await service.list(app, actor));
  }

  if (parts.length === 2 && parts[1] === 'session' && req.method === 'POST') {
    return json(res, 200, await service.startSession(app, actor, parts[0]));
  }

  if (parts.length === 2 && parts[1] === 'request' && req.method === 'POST') {
    const upstream = await service.request(app, actor, parts[0], await readJson(req));
    return sendToolResponse(res, upstream);
  }

  if (parts.length === 1 && req.method === 'DELETE') {
    return json(res, 200, await service.disconnect(app, actor, parts[0]));
  }

  throw new HttpError(404, 'Unknown connections endpoint.', 'not_found');
}

function decodeHeader(value) {
  try {
    return decodeURIComponent(String(value || ''));
  } catch {
    return String(value || '');
  }
}

function fail(res, error) {
  if (error instanceof HttpError || error instanceof ConnectionError) {
    return json(res, error.status, { error: error.message, code: error.code });
  }

  console.error('Connections error', error);

  return json(res, 500, { error: 'Something went wrong.' });
}

/**
 * @param deps.currentUser (req, ctx) => { user, viaCookie } from the built-in backend
 * @param deps.loadConfig (ctx) => the app's studio.backend.json for that environment
 * @param deps.inAppScope (appId, fn) => fn run inside the organization that owns the app (host.mjs)
 * @param deps.scopeKey () => the organization the current request runs in (caches per organization)
 */
export function createConnections(
  sql,
  {
    masterKey = '',
    previousKey = '',
    currentUser,
    loadConfig,
    clientIp,
    env = process.env,
    transport = fetch,
    store,
    inAppScope = (_appId, fn) => fn(),
    scopeKey = () => '',
  },
) {
  const settings = nangoSettingsLoader(sql, { masterKey, previousKey, env, scopeKey });

  const service = createConnectionService({
    store: store ?? sqlConnectionStore(sql),
    provider: async () => {
      const value = await settings();

      return createNango({
        serverUrl: value.NANGO_SERVER_URL,
        secretKey: value.NANGO_SECRET_KEY,
        connectUrl: value.NANGO_CONNECT_URL,
        transport,
      });
    },
  });

  function limited(res, app, who) {
    if (!allow(`conn:${app.appId}:${app.env}`, PER_APP) || !allow(`conn:${app.appId}:${who}`, PER_PERSON)) {
      res.setHeader('Retry-After', '60');
      json(res, 429, { error: 'Too many requests. Try again in a minute.', code: 'rate_limited' });

      return true;
    }

    return false;
  }

  /** From the app's pages: <mount>_connections/<rest>. */
  async function handleApp(req, res, ctx, rest) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS);
      return res.end();
    }

    try {
      const config = await loadConfig(ctx);
      const auth = await currentUser(req, ctx);

      // Cookie-authenticated changes must come from the app's own script (no cross-site forms).
      if (auth.viaCookie && req.method !== 'GET' && req.headers['x-studio'] !== '1') {
        throw new HttpError(403, 'Missing X-Studio header.', 'csrf');
      }

      const app = { appId: ctx.appId, env: ctx.env, specs: declaredConnections(config) };
      const user = auth.user;

      const actor = user
        ? { userId: user.id, email: user.email, name: user.name, isAdmin: Boolean(config && isAdmin(config, user)) }
        : {};

      if (limited(res, app, user?.id ?? clientIp(req))) {
        return undefined;
      }

      return await dispatch(service, req, res, app, actor, rest);
    } catch (error) {
      return fail(res, error);
    }
  }

  /** From an app's own server: /_connections/<rest>, with its app key. */
  async function handleServer(req, res, rest) {
    try {
      const header = String(req.headers.authorization || '');
      const key = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      const verified = verifyAppKey(key, [masterKey, previousKey]);

      if (!verified) {
        throw new HttpError(401, 'This app key is not valid. Publish the app again to refresh it.', 'bad_app_key');
      }

      // The key names the app; everything after this runs inside the app's organization.
      return await inAppScope(verified.appId, () => serveForApp(req, res, rest, verified));
    } catch (error) {
      return fail(res, error);
    }
  }

  async function serveForApp(req, res, rest, verified) {
    try {
      const rows = await sql`
        select manifest from studio_app_manifests where app_id = ${verified.appId}`.catch((error) => {
        if (error?.code === '42P01') {
          return [];
        }

        throw error;
      });

      const userId = String(req.headers['x-devr-user'] || '');

      if (userId && (!USER_ID.test(userId) || userId === 'shared')) {
        throw new HttpError(
          400,
          'X-Devr-User must be the app’s id for the person (letters, digits, . _ @ -).',
          'invalid',
        );
      }

      const app = { appId: verified.appId, env: verified.env, specs: declaredConnections(rows[0]?.manifest) };

      const actor = {
        server: true,
        userId: userId || undefined,
        email: String(req.headers['x-devr-user-email'] || '').slice(0, 254) || undefined,
        name: decodeHeader(req.headers['x-devr-user-name']).slice(0, 120) || undefined,

        // The app's own server decides who its admins are.
        isAdmin: req.headers['x-devr-user-admin'] === '1',
      };

      if (limited(res, app, userId || 'server')) {
        return undefined;
      }

      return await dispatch(service, req, res, app, actor, rest);
    } catch (error) {
      return fail(res, error);
    }
  }

  return { handleApp, handleServer, service };
}
