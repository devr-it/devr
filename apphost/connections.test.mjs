import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  connectionOwner,
  createConnections,
  createConnectionService,
  declaredConnections,
  planProxyRequest,
  verifyAppKey,
} from './connections.mjs';
import { createNango } from './nango.mjs';

const APP_A = '11111111-1111-4111-8111-111111111111';
const APP_B = '22222222-2222-4222-8222-222222222222';

/** A fake Nango: integrations, connections tagged by owner, and a proxy that echoes which connection it used. */
function fakeNango({ ignoreFilters = false } = {}) {
  const state = {
    integrations: [
      { unique_key: 'google-sheet', provider: 'google-sheet', display_name: 'Google Sheets' },
      { unique_key: 'team-slack', provider: 'slack', display_name: 'Slack' },
    ],
    connections: [],
    sessions: [],
    calls: [],
  };

  const reply = (status, body) =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  const transport = async (url, init) => {
    const parsed = new URL(url);
    const headers = init.headers;
    state.calls.push({ method: init.method, path: parsed.pathname, search: parsed.search, headers, body: init.body });

    if (headers.Authorization !== 'Bearer nango-secret') {
      return reply(401, { error: 'unauthorized' });
    }

    if (parsed.pathname === '/integrations') {
      return reply(200, { data: state.integrations });
    }

    if (parsed.pathname === '/connect/sessions' && init.method === 'POST') {
      const body = JSON.parse(init.body);
      state.sessions.push(body);
      return reply(201, { data: { token: `tok_${state.sessions.length}`, expires_at: '2030-01-01T00:00:00Z' } });
    }

    if (parsed.pathname === '/connections' && init.method === 'GET') {
      const owner = parsed.searchParams.get('tags[end_user_id]');
      const list = ignoreFilters ? state.connections : state.connections.filter((item) => item.tags.end_user_id === owner);
      return reply(200, { connections: list });
    }

    if (parsed.pathname.startsWith('/connections/') && init.method === 'DELETE') {
      const id = decodeURIComponent(parsed.pathname.slice('/connections/'.length));
      const before = state.connections.length;
      state.connections = state.connections.filter(
        (item) => !(item.connection_id === id && item.provider_config_key === parsed.searchParams.get('provider_config_key')),
      );
      return state.connections.length < before ? reply(200, { success: true }) : reply(404, { error: 'not found' });
    }

    if (parsed.pathname.startsWith('/proxy/')) {
      return reply(200, {
        connection: headers['Connection-Id'],
        integration: headers['Provider-Config-Key'],
        path: parsed.pathname.slice('/proxy/'.length) + parsed.search,
        method: init.method,
      });
    }

    return reply(404, { error: 'unknown' });
  };

  const connect = (owner, integration = 'google-sheet', id = `conn-${state.connections.length + 1}`) => {
    state.connections.push({
      id: state.connections.length + 1,
      connection_id: id,
      provider_config_key: integration,
      provider: integration,
      created: new Date(Date.UTC(2026, 0, state.connections.length + 1)).toISOString(),
      tags: { end_user_id: owner },
    });
    return id;
  };

  return { state, transport, connect };
}

function memoryStore() {
  const seen = new Set();
  const log = [];

  return {
    log,
    seen: async ({ app, owner, integration, connectionId }) => {
      const key = `${app.appId}|${owner}|${integration}|${connectionId}`;
      const fresh = !seen.has(key);
      seen.add(key);
      return fresh;
    },
    forget: async ({ app, owner, integration, connectionId }) => {
      seen.delete(`${app.appId}|${owner}|${integration}|${connectionId}`);
    },
    audit: async (entry) => {
      log.push(entry);
    },
  };
}

function setup(options) {
  const nango = fakeNango(options);
  const store = memoryStore();
  const service = createConnectionService({
    store,
    provider: async () => createNango({ serverUrl: 'http://nango:3003', secretKey: 'nango-secret', transport: nango.transport }),
  });
  const specs = declaredConnections({
    connections: [
      { provider: 'google-sheet', scopes: ['https://www.googleapis.com/auth/spreadsheets'], mode: 'per-person' },
      { provider: 'slack', mode: 'shared', label: 'Team Slack' },
    ],
  });
  const appA = { appId: APP_A, env: 'prod', specs };
  const appB = { appId: APP_B, env: 'prod', specs };

  return { nango, store, service, appA, appB };
}

const xavier = { userId: 'user-x', email: 'x@example.com', name: 'X' };
const yara = { userId: 'user-y', email: 'y@example.com', name: 'Y' };
const admin = { userId: 'user-admin', email: 'a@example.com', isAdmin: true };

test('connect sessions are for the signed-in person, this app and the declared tool only', async () => {
  const { nango, service, appA } = setup();
  const session = await service.startSession(appA, xavier, 'google-sheet');

  assert.equal(session.connectLink, 'https://connect.nango.dev/?session_token=tok_1');

  const [body] = nango.state.sessions;
  assert.equal(body.tags.end_user_id, `${APP_A}:user-x`);
  assert.equal(body.tags.organization_id, APP_A);
  assert.deepEqual(body.allowed_integrations, ['google-sheet']);
  assert.equal(
    body.integrations_config_defaults['google-sheet'].connection_config.oauth_scopes_override,
    'https://www.googleapis.com/auth/spreadsheets',
  );

  await assert.rejects(service.startSession(appA, {}, 'google-sheet'), { code: 'sign_in_required' });
  await assert.rejects(service.startSession(appA, xavier, 'github'), { code: 'unknown_connection' });

  // Shared accounts: app admins only; the integration is found by provider when its key differs.
  await assert.rejects(service.startSession(appA, xavier, 'slack'), { code: 'forbidden' });
  await service.startSession(appA, admin, 'slack');
  assert.equal(nango.state.sessions[1].tags.end_user_id, `${APP_A}:shared`);
  assert.deepEqual(nango.state.sessions[1].allowed_integrations, ['team-slack']);
});

test('a tool the workspace has not set up in Nango says so', async () => {
  const { service } = setup();
  const app = { appId: APP_A, env: 'dev', specs: declaredConnections({ connections: [{ provider: 'hubspot' }] }) };

  await assert.rejects(service.startSession(app, xavier, 'hubspot'), { code: 'integration_missing', status: 424 });

  const listed = await service.list(app, xavier);
  assert.equal(listed.items[0].available, false);
});

test('per-person calls use only that person’s connection in that app', async () => {
  const { nango, service, appA, appB } = setup();
  const xConn = nango.connect(`${APP_A}:user-x`);
  nango.connect(`${APP_A}:user-y`);
  nango.connect(`${APP_B}:user-x`);

  const response = await service.request(appA, xavier, 'google-sheet', {
    method: 'GET',
    path: '/v4/spreadsheets/abc/values/A1:B2',
    query: { majorDimension: 'ROWS' },
  });
  const echoed = await response.json();
  assert.equal(echoed.connection, xConn);
  assert.equal(echoed.integration, 'google-sheet');
  assert.equal(echoed.path, 'v4/spreadsheets/abc/values/A1:B2?majorDimension=ROWS');

  const forY = await (await service.request(appA, yara, 'google-sheet', { path: 'x' })).json();
  assert.notEqual(forY.connection, xConn);

  // App B's own connection for the same person is a different one; app A's is never used there.
  const inB = await (await service.request(appB, xavier, 'google-sheet', { path: 'x' })).json();
  assert.notEqual(inB.connection, xConn);

  // Someone who never connected gets "connect first", not another person's account.
  await assert.rejects(service.request(appA, { userId: 'user-z' }, 'google-sheet', { path: 'x' }), {
    code: 'not_connected',
  });
  await assert.rejects(service.request(appA, {}, 'google-sheet', { path: 'x' }), { code: 'sign_in_required' });
});

test('even a connection service that ignores the filter never hands over someone else’s connection', async () => {
  const { nango, service, appA } = setup({ ignoreFilters: true });
  nango.connect(`${APP_B}:user-x`);
  nango.connect(`${APP_A}:user-y`);

  await assert.rejects(service.request(appA, xavier, 'google-sheet', { path: 'x' }), { code: 'not_connected' });

  const listed = await service.list(appA, xavier);
  assert.equal(listed.items.find((item) => item.provider === 'google-sheet').connected, false);
});

test('shared connections are one account for the app, used by any signed-in person', async () => {
  const { nango, service, appA, appB } = setup();
  const shared = nango.connect(`${APP_A}:shared`, 'team-slack');

  const echoed = await (await service.request(appA, yara, 'slack', { method: 'POST', path: 'chat.postMessage', body: { text: 'hi' } })).json();
  assert.equal(echoed.connection, shared);
  assert.equal(echoed.method, 'POST');

  await assert.rejects(service.request(appB, yara, 'slack', { path: 'chat.postMessage' }), { code: 'not_connected' });
  await assert.rejects(service.request(appA, {}, 'slack', { path: 'x' }), { code: 'sign_in_required' });
});

test('list shows each person their own connections and audits the first sighting', async () => {
  const { nango, service, store, appA } = setup();
  nango.connect(`${APP_A}:user-x`);

  const forX = await service.list(appA, xavier);
  assert.equal(forX.configured, true);
  assert.deepEqual(
    forX.items.map((item) => [item.provider, item.label, item.mode, item.connected, item.canManage]),
    [
      ['google-sheet', 'Google Sheet', 'per-person', true, true],
      ['slack', 'Team Slack', 'shared', false, false],
    ],
  );

  const forY = await service.list(appA, yara);
  assert.equal(forY.items[0].connected, false);

  await service.list(appA, xavier);
  assert.deepEqual(
    store.log.map((entry) => [entry.action, entry.email]),
    [['app.connection_connect', 'x@example.com']],
  );
});

test('disconnect removes only that person’s connection and is audited', async () => {
  const { nango, service, store, appA } = setup();
  nango.connect(`${APP_A}:user-x`);
  const yConn = nango.connect(`${APP_A}:user-y`);
  nango.connect(`${APP_A}:shared`, 'team-slack');

  assert.deepEqual(await service.disconnect(appA, xavier, 'google-sheet'), { disconnected: 1 });
  assert.deepEqual(
    nango.state.connections.map((item) => item.connection_id).sort(),
    [yConn, 'conn-3'].sort(),
  );
  assert.equal(store.log.at(-1).action, 'app.connection_disconnect');

  // Disconnecting again changes nothing; shared accounts need an app admin.
  assert.deepEqual(await service.disconnect(appA, xavier, 'google-sheet'), { disconnected: 0 });
  await assert.rejects(service.disconnect(appA, yara, 'slack'), { code: 'forbidden' });
  assert.deepEqual(await service.disconnect(appA, admin, 'slack'), { disconnected: 1 });
});

test('without Nango set up, the list says so and calls explain it', async () => {
  const service = createConnectionService({
    store: memoryStore(),
    provider: async () => createNango({ serverUrl: '', secretKey: '' }),
  });
  const app = { appId: APP_A, env: 'prod', specs: declaredConnections({ connections: [{ provider: 'google-sheet' }] }) };

  const listed = await service.list(app, xavier);
  assert.equal(listed.configured, false);
  assert.equal(listed.items[0].available, false);
  await assert.rejects(service.startSession(app, xavier, 'google-sheet'), { code: 'not_configured', status: 503 });
});

test('proxied calls stay on the tool’s own API', () => {
  assert.deepEqual(planProxyRequest({ path: '/v1/items?limit=2', query: { page: 3 } }), {
    method: 'GET',
    path: 'v1/items?limit=2&page=3',
    headers: {},
    body: undefined,
  });

  const post = planProxyRequest({ method: 'post', path: 'v1/items', body: { a: 1 }, headers: { 'X-Thing': 'y' } });
  assert.equal(post.body, '{"a":1}');
  assert.equal(post.headers['Content-Type'], 'application/json');

  for (const path of ['https://evil.example.com/x', '//evil.example.com', '../admin', 'a/../../b', 'a/%2e%2e/b', '', 'a b']) {
    assert.throws(() => planProxyRequest({ path }), { code: 'invalid' }, path);
  }

  for (const header of ['Authorization', 'Connection-Id', 'Provider-Config-Key', 'Base-Url-Override', 'Nango-Proxy-X', 'Cookie']) {
    assert.throws(() => planProxyRequest({ path: 'x', headers: { [header]: 'v' } }), { code: 'invalid' }, header);
  }

  assert.throws(() => planProxyRequest({ method: 'TRACE', path: 'x' }), { code: 'invalid' });
});

test('owners and manifests', () => {
  assert.equal(connectionOwner(APP_A, 'per-person', 'u1'), `${APP_A}:u1`);
  assert.equal(connectionOwner(APP_A, 'shared', undefined), `${APP_A}:shared`);
  assert.throws(() => connectionOwner(APP_A, 'per-person', ''), { code: 'sign_in_required' });
  assert.throws(() => connectionOwner(APP_A, 'per-person', 'shared'), { code: 'sign_in_required' });

  assert.deepEqual(
    declaredConnections({ connections: [{ provider: 'Bad Id' }, { provider: 'notion', mode: 'weird' }, null] }),
    [{ provider: 'notion', integration: undefined, label: undefined, scopes: [], mode: 'per-person' }],
  );
  assert.deepEqual(declaredConnections(null), []);
});

test('app keys name one app and one environment', () => {
  const master = 'm'.repeat(40);
  const sign = (key, appId, env) =>
    `syk1.${appId}.${env}.${crypto.createHmac('sha256', key).update(`devr-app-key:v1:${appId}:${env}`).digest('base64url')}`;

  assert.deepEqual(verifyAppKey(sign(master, APP_A, 'prod'), [master]), { appId: APP_A, env: 'prod' });
  assert.deepEqual(verifyAppKey(sign(master, APP_A, 'dev'), ['', master]), { appId: APP_A, env: 'dev' });

  // Signed with another key, or edited to name another app: refused.
  assert.equal(verifyAppKey(sign('o'.repeat(40), APP_A, 'prod'), [master]), null);
  assert.equal(verifyAppKey(sign(master, APP_A, 'prod').replace(APP_A, APP_B), [master]), null);
  assert.equal(verifyAppKey('nonsense', [master]), null);
  assert.equal(verifyAppKey(sign(master, APP_A, 'prod'), []), null);
});

/* ---------- over HTTP ---------- */

function fakeRequest({ method = 'GET', headers = {}, body } = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];

  return {
    method,
    headers,
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {
      yield* chunks;
    },
  };
}

function fakeResponse() {
  const res = { status: 0, headers: {}, chunks: [] };
  res.writeHead = (status, headers = {}) => Object.assign(res, { status, headers: { ...res.headers, ...headers } });
  res.setHeader = (name, value) => (res.headers[name] = value);
  res.write = (chunk) => res.chunks.push(Buffer.from(chunk));
  res.end = (chunk) => {
    if (chunk) {
      res.chunks.push(Buffer.from(chunk));
    }
  };
  res.json = () => JSON.parse(Buffer.concat(res.chunks).toString('utf-8'));

  return res;
}

test('an app’s own server uses its app key: one app, its declared tools, the person it names', async () => {
  const master = 'm'.repeat(40);
  const keyFor = (appId) =>
    `syk1.${appId}.prod.${crypto.createHmac('sha256', master).update(`devr-app-key:v1:${appId}:prod`).digest('base64url')}`;
  const nango = fakeNango();
  const xConn = nango.connect(`${APP_A}:user-x`);
  nango.connect(`${APP_B}:user-x`);

  const manifests = {
    [APP_A]: { connections: [{ provider: 'google-sheet', mode: 'per-person' }] },
    [APP_B]: { connections: [] },
  };
  const sql = (strings, ...values) => {
    const text = strings.join('?');

    if (text.includes('studio_app_manifests')) {
      return Promise.resolve(manifests[values[0]] ? [{ manifest: manifests[values[0]] }] : []);
    }

    return Promise.resolve([]);
  };
  sql.json = (value) => value;

  const { handleServer } = createConnections(sql, {
    masterKey: master,
    clientIp: () => '127.0.0.1',
    currentUser: async () => ({ user: null }),
    loadConfig: async () => null,
    env: { NANGO_SERVER_URL: 'http://nango:3003', NANGO_SECRET_KEY: 'nango-secret' },
    transport: nango.transport,
    store: memoryStore(),
  });

  const call = async (key, user, body) => {
    const res = fakeResponse();
    await handleServer(
      fakeRequest({
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, ...(user ? { 'x-devr-user': user } : {}) },
        body,
      }),
      res,
      'google-sheet/request',
    );
    return res;
  };

  const ok = await call(keyFor(APP_A), 'user-x', { path: 'v4/spreadsheets/abc' });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['X-Devr-Connection'], 'tool');
  assert.equal(ok.json().connection, xConn);

  // App B has the person connected too, but does not declare the tool: refused.
  assert.equal((await call(keyFor(APP_B), 'user-x', { path: 'x' })).json().code, 'unknown_connection');

  // A made-up or edited key, or no person for a per-person tool.
  assert.equal((await call('syk1.nope', 'user-x', { path: 'x' })).status, 401);
  assert.equal((await call(keyFor(APP_A).replace(APP_A, APP_B), 'user-x', { path: 'x' })).status, 401);
  assert.equal((await call(keyFor(APP_A), undefined, { path: 'x' })).status, 401);
  assert.equal((await call(keyFor(APP_A), 'shared', { path: 'x' })).status, 400);
});
