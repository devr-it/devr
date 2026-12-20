import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { agentToken, checkId, clampLimits, containerSpec, createSandboxes, MAX_LIMITS, names } from './sandboxes.mjs';
import { appHost, checkPreviewToken, createRunnerServer, parsePreviewHost, previewToken } from './server.mjs';

const SECRET = 's'.repeat(40);

test('sandbox ids are strict', () => {
  assert.equal(checkId('Proj-123'), 'proj-123');

  for (const bad of ['', 'ab', '../x', 'a b', 'x'.repeat(64), '-abc', 'abc_def']) {
    assert.throws(() => checkId(bad), /Sandbox ids/);
  }
});

test('every container is locked down', () => {
  const spec = containerSpec({ id: 'abc', image: 'img', secret: SECRET, limits: clampLimits({}), runtime: 'runsc' });
  const host = spec.HostConfig;

  assert.equal(spec.User, '1000:1000');
  assert.equal(host.ReadonlyRootfs, true);
  assert.deepEqual(host.CapDrop, ['ALL']);
  assert.deepEqual(host.SecurityOpt, ['no-new-privileges']);
  assert.equal(host.NetworkMode, 'devr-sb-abc');
  assert.equal(host.Runtime, 'runsc');
  assert.equal(host.Memory, host.MemorySwap);
  assert.ok(host.PidsLimit > 0);
  assert.equal(host.Privileged, undefined);
  assert.equal(host.Binds, undefined);
  assert.deepEqual(host.Mounts, [{ Type: 'volume', Source: 'devr-ws-abc', Target: '/workspace' }]);
  assert.deepEqual(spec.Env, [`SANDBOX_TOKEN=${agentToken(SECRET, 'abc')}`]);
});

test('sandbox bridges carry the name the host firewall matches', () => {
  const { bridge } = names('a-very-long-project-id-that-goes-on');
  assert.match(bridge, /^devr[0-9a-f]{11}$/);
  assert.notEqual(names('abc').bridge, names('abd').bridge);
});

test('limits are clamped to the maximum', () => {
  assert.deepEqual(clampLimits({ memoryMb: 1e9, cpus: 99, pids: -1 }), {
    memoryMb: MAX_LIMITS.memoryMb,
    cpus: MAX_LIMITS.cpus,
    pids: 1024,
  });
});

test('each sandbox has its own token', () => {
  assert.notEqual(agentToken(SECRET, 'aaa'), agentToken(SECRET, 'bbb'));
  assert.notEqual(agentToken(SECRET, 'aaa'), agentToken('t'.repeat(40), 'aaa'));
});

test('preview hosts and tokens', () => {
  assert.deepEqual(parsePreviewHost('abc-1--preview.dev.devr.it', 'dev.devr.it'), { id: 'abc-1', port: null });
  assert.deepEqual(parsePreviewHost('ABC--5173--preview.dev.devr.it:443', 'dev.devr.it'), { id: 'abc', port: 5173 });
  assert.equal(parsePreviewHost('abc--7070--preview.dev.devr.it', 'dev.devr.it'), null);
  assert.equal(parsePreviewHost('abc--preview.evil.it', 'dev.devr.it'), null);
  assert.equal(parsePreviewHost('x.abc--preview.dev.devr.it', 'dev.devr.it'), null);
  assert.equal(parsePreviewHost('abc.dev.devr.it', 'dev.devr.it'), null);

  const future = Math.floor(Date.now() / 1000) + 60;
  const token = previewToken(SECRET, 'abc', future);
  assert.equal(checkPreviewToken(SECRET, 'abc', token), true);
  assert.equal(checkPreviewToken(SECRET, 'abd', token), false);
  assert.equal(checkPreviewToken(SECRET, 'abc', previewToken(SECRET, 'abc', future - 120)), false);
  assert.equal(checkPreviewToken(SECRET, 'abc', `${future + 999}.${token.split('.')[1]}`), false);
});

test('idle sandboxes are stopped; their files stay', async () => {
  let clock = 0;
  const stopped = [];
  const docker = {
    listContainers: async () => [
      { State: 'running', Labels: { 'devr.project': 'busy' } },
      { State: 'running', Labels: { 'devr.project': 'idle' } },
    ],
    stopContainer: async (name) => stopped.push(name),
    removeVolume: async () => assert.fail('never removes files'),
  };
  const sandboxes = createSandboxes({ docker, image: 'img', secret: SECRET, idleMinutes: 10, now: () => clock });

  await sandboxes.reapIdle();
  clock = 11 * 60_000;
  sandboxes.touch('busy');
  assert.deepEqual(await sandboxes.reapIdle(), ['idle']);
  assert.deepEqual(stopped, ['devr-sb-idle']);
});

/* ---------- HTTP side, with a stand-in for the sandboxes ---------- */

let runner;
let base;
let app;
let appPort;

before(async () => {
  app = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ path: req.url, cookie: req.headers.cookie ?? null }));
  });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  appPort = app.address().port;

  const fake = {
    ensure: async (id) => ({ id, status: 'running' }),
    status: async (id) => ({ id, status: 'running' }),
    stop: async (id) => ({ id, status: 'stopped' }),
    destroy: async (id) => ({ id, status: 'absent' }),
    touch: () => undefined,
    hold: () => () => undefined,
    ready: async () => undefined,
    awake: async () => true,
    warm: () => true,
    doubt: () => undefined,
    justStarted: () => false,
    host: async () => '127.0.0.1',
    agentUrl: async () => `http://127.0.0.1:${appPort}`,
    agentToken: (id) => agentToken(SECRET, id),
  };

  runner = createRunnerServer({
    sandboxes: fake,
    secret: SECRET,
    previewDomain: 'dev.devr.test',
    fetchImpl: async () => new Response(JSON.stringify({ ports: [appPort] })),
  });
  await new Promise((resolve) => runner.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${runner.address().port}`;
});

after(() => {
  runner.close();
  app.close();
});

/** Requests with a chosen Host header (fetch does not allow setting it). */
function request(path, { host, headers = {}, method = 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${base}${path}`,
      { method, headers: { ...headers, ...(host ? { Host: host } : {}) } },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('the Studio API needs the runner secret', async () => {
  assert.equal((await request('/sandboxes/abc')).status, 401);
  assert.equal(
    (await request('/sandboxes/abc', { headers: { Authorization: `Bearer ${'x'.repeat(40)}` } })).status,
    401,
  );

  const ok = await request('/sandboxes/abc', { headers: { Authorization: `Bearer ${SECRET}` } });
  assert.equal(ok.status, 200);
  assert.equal((await request('/sandboxes/..%2Fx', { headers: { Authorization: `Bearer ${SECRET}` } })).status, 400);
});

test('a preview opens only through a link from Devr, and the app never sees the runner cookie', async () => {
  const host = 'abc--preview.dev.devr.test';
  assert.equal((await request('/', { host })).status, 403);

  const link = await new Promise((resolve) => {
    const req = http.request(
      `${base}/sandboxes/abc/preview-link`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${SECRET}`, 'Content-Type': 'application/json' },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve(JSON.parse(body)));
      },
    );
    req.end(JSON.stringify({ path: '/orders' }));
  });

  const url = new URL(link.url);
  assert.equal(url.hostname, host);

  const opened = await request(`${url.pathname}${url.search}`, { host });
  assert.equal(opened.status, 302);
  assert.equal(opened.headers.location, '/orders');

  const cookie = opened.headers['set-cookie'][0].split(';')[0];
  const page = await request('/orders?x=1', { host, headers: { Cookie: `${cookie}; theme=dark` } });
  assert.equal(page.status, 200);
  assert.deepEqual(JSON.parse(page.body), { path: '/orders?x=1', cookie: 'theme=dark' });

  // The quiet way in: no app request, just the cookie.
  const quiet = await new Promise((resolve) => {
    const req = http.request(
      `${base}/sandboxes/abc/preview-link`,
      { method: 'POST', headers: { Authorization: `Bearer ${SECRET}`, 'Content-Type': 'application/json' } },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve(JSON.parse(body)));
      },
    );
    req.end(JSON.stringify({ open: true }));
  });
  const opener = new URL(quiet.url);
  assert.equal(opener.pathname, '/__devr/open');
  assert.equal(quiet.origin, `https://${host}`);

  const primed = await request(`${opener.pathname}${opener.search}`, { host });
  assert.equal(primed.status, 204);
  assert.match(primed.headers['set-cookie'][0], /^devr_preview=/);

  // The same cookie does not open another project's preview.
  assert.equal((await request('/', { host: 'abd--preview.dev.devr.test', headers: { Cookie: cookie } })).status, 403);
});

test('previews reach the app as localhost, so dev servers that check the host (Vite) answer', () => {
  const req = { headers: { host: 'abc--5173--preview.preview.devr.test', 'x-forwarded-proto': 'https' }, socket: {} };

  assert.deepEqual(appHost(req, 5173), {
    host: 'localhost:5173',
    'x-forwarded-host': 'abc--5173--preview.preview.devr.test',
    'x-forwarded-proto': 'https',
  });
});
