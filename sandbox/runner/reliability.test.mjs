/*
 * Waking, pausing, capacity and what people see meanwhile: the real sandbox manager and HTTP
 * side over a stand-in for Docker. Every "container" is this machine (127.0.0.1).
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { afterEach, test } from 'node:test';
import { createSandboxes } from './sandboxes.mjs';
import { appOrigin, createRunnerServer, previewToken } from './server.mjs';

const SECRET = 's'.repeat(40);
const DOMAIN = 'preview.test';
const MINUTE = 60_000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cleanups = [];

afterEach(async () => {
  for (const clean of cleanups.splice(0)) {
    await clean();
  }
});

/** Docker with containers that only exist in a table. */
function fakeDocker({ startMs = 0 } = {}) {
  const containers = new Map();
  const calls = [];
  let most = 0;
  const id = (name) => name.replace('devr-sb-', '');
  const running = () => [...containers].filter(([, up]) => up).map(([name]) => id(name));

  return {
    calls,
    running,
    most: () => most,
    count: (call) => calls.filter(([name]) => name === call).length,
    seed: (...ids) => ids.forEach((item) => containers.set(`devr-sb-${item}`, true)),
    listContainers: async () => {
      calls.push(['list']);
      await wait(1);
      return [...containers].map(([name, up]) => ({
        State: up ? 'running' : 'exited',
        Labels: { 'devr.project': id(name) },
      }));
    },
    inspectContainer: async (name) => {
      calls.push(['inspect', id(name)]);
      return containers.has(name)
        ? {
            State: { Running: containers.get(name) },
            NetworkSettings: { Networks: { [name]: { IPAddress: containers.get(name) ? '127.0.0.1' : '' } } },
          }
        : null;
    },
    inspectNetwork: async () => null,
    createNetwork: async () => undefined,
    createVolume: async () => undefined,
    removeVolume: async () => assert.fail('never removes files'),
    createContainer: async (name) => containers.set(name, false),
    startContainer: async (name) => {
      calls.push(['start', id(name)]);
      await wait(startMs);
      containers.set(name, true);
      most = Math.max(most, running().length);
    },
    stopContainer: async (name) => {
      calls.push(['stop', id(name)]);
      containers.set(name, false);
    },
  };
}

/** A runner with its agent and one app, both served from this process. */
async function rig({ startMs, agentReply, ...options } = {}) {
  let clock = 0;
  const docker = fakeDocker({ startMs });
  const ports = { app: 0 };
  const streams = [];

  const listen = async (server) => {
    const sockets = new Set();
    server.on('connection', (socket) => sockets.add(socket));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise((done) => (sockets.forEach((socket) => socket.destroy()), server.close(done))));

    return server.address().port;
  };

  const agentPort = await listen(
    http.createServer((req, res) => {
      if (/\/(events|stream)/.test(req.url)) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(': open\n\n');
        streams.push(res);
      } else {
        res.end('{}');
      }
    }),
  );

  const app = http.createServer((req, res) => res.end('the app'));
  app.on('upgrade', (req, socket) => {
    socket.on('error', () => undefined);
    socket.write(`HTTP/1.1 101 OK\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n${req.headers.cookie ?? ''}`);
  });
  ports.app = await listen(app);

  const sandboxes = createSandboxes({
    docker,
    image: 'img',
    secret: SECRET,
    idleMinutes: 20,
    now: () => clock + performance.now(),
    fetchImpl: async (url) =>
      url.endsWith('/exec')
        ? agentReply
          ? agentReply()
          : Response.json({ processes: [], busy: false })
        : Response.json({ ok: true }),
    ...options,
  });
  const runner = createRunnerServer({ sandboxes, secret: SECRET, previewDomain: DOMAIN, agentPort });
  const port = await listen(runner);

  const call = (path, { host, method = 'GET', headers = {}, body, keep } = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        { port, host: '127.0.0.1', path, method, headers: { ...(host ? { Host: host } : {}), ...headers } },
        (res) => {
          if (keep) {
            resolve({ status: res.statusCode, close: () => req.destroy(), res: res.resume() });
            return;
          }

          let text = '';
          res.on('data', (chunk) => (text += chunk));
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
        },
      );
      req.on('error', (error) => (keep ? undefined : reject(error)));
      req.end(body);
    });

  return {
    docker,
    sandboxes,
    streams,
    port,
    ports,
    pass: (ms) => (clock += ms),
    api: (path, options = {}) =>
      call(`/sandboxes/${path}`, { ...options, headers: { Authorization: `Bearer ${SECRET}`, ...options.headers } }),
    preview: (id, path = '/', { appPort = ports.app, page = true, cookie = true, ...options } = {}) =>
      call(path, {
        ...options,
        host: `${id}--${appPort}--preview.${DOMAIN}`,
        headers: {
          Accept: page ? 'text/html,application/xhtml+xml' : '*/*',
          ...(cookie ? { Cookie: previewCookie(id) } : {}),
          ...options.headers,
        },
      }),
  };
}

const previewCookie = (id) => `devr_preview=${previewToken(SECRET, id, Math.floor(Date.now() / 1000) + 600)}`;

const closedPort = async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));

  return port;
};

/* ---------- what people see ---------- */

test('a person gets a page, the app’s own requests get JSON', async () => {
  const { preview } = await rig();

  const locked = await preview('abc', '/', { cookie: false });
  assert.equal(locked.status, 403);
  assert.match(locked.headers['content-type'], /text\/html/);
  assert.match(locked.text, /Open this preview from Devr/);
  assert.doesNotMatch(locked.text, /http-equiv="refresh"/);

  const expired = await preview('abc', '/?__devr_preview=1.x', { cookie: false });
  assert.match(expired.text, /This preview link expired/);

  const json = await preview('abc', '/', { cookie: false, page: false });
  assert.equal(JSON.parse(json.text).code, 'preview_locked');

  const post = await preview('abc', '/', { cookie: false, method: 'POST' });
  assert.equal(JSON.parse(post.text).code, 'preview_locked');
});

test('a page never repeats the request, and gives away no address or id', async () => {
  const { preview } = await rig();
  const answer = await preview('secretid', '/<script>alert(1)</script>?q=%3Cimg%3E', {
    appPort: await closedPort(),
    headers: { Referer: 'https://x/<b>', 'X-Forwarded-For': '10.9.8.7' },
  });

  assert.equal(answer.status, 502);
  assert.doesNotMatch(answer.text, /alert|img|secretid|127\.0\.0\.1|10\.9\.8\.7|ECONNREFUSED|preview\.test|<b>/);
  assert.match(answer.headers['content-security-policy'], /default-src 'none'.*script-src 'nonce-/);
  assert.doesNotMatch(answer.text, /(src|href)=/);
});

test('a sandbox that takes long to wake shows “Starting your app…”, then the app', async () => {
  const { preview, docker } = await rig({ startMs: 1800 });
  const first = await preview('abc');

  assert.equal(first.status, 503);
  assert.match(first.text, /Starting your app/);
  assert.match(first.text, /location\.reload/);

  await wait(700);
  assert.equal((await preview('abc')).text, 'the app');
  assert.equal(docker.count('start'), 1);
});

test('a port nothing answers on yet says starting at first, then not running', async () => {
  const { preview, pass } = await rig();
  const appPort = await closedPort();

  assert.match((await preview('abc', '/', { appPort })).text, /Starting your app/);
  pass(2 * MINUTE);
  assert.match((await preview('abc', '/', { appPort })).text, /isn’t running yet/);
  assert.equal(JSON.parse((await preview('abc', '/', { appPort, page: false })).text).code, 'unreachable');
});

/* ---------- waking and pausing ---------- */

test('watching never wakes a paused sandbox; using it does', async () => {
  const { api, docker } = await rig();
  const command = '11111111-1111-4111-8111-111111111111';

  for (const path of [
    'agent/events',
    'agent/ports',
    'agent/exec',
    `agent/exec/${command}`,
    `agent/exec/${command}/stream`,
  ]) {
    const answer = await api(`abc/${path}`);
    assert.equal(answer.status, 409, path);
    assert.equal(JSON.parse(answer.text).code, 'stopped');
  }

  assert.deepEqual(JSON.parse((await api('abc/touch', { method: 'POST' })).text), { id: 'abc', status: 'stopped' });
  assert.equal(docker.count('start'), 0);

  assert.equal((await api('abc/agent/exec', { method: 'POST', body: '{}' })).status, 200);
  assert.equal(docker.count('start'), 1);
  assert.equal(JSON.parse((await api('abc/touch', { method: 'POST' })).text).status, 'running');
});

test('a stream ends for its viewer when the sandbox side goes away', async () => {
  const { api, streams } = await rig();
  await api('abc/start', { method: 'POST' });
  const feed = await api('abc/agent/events', { keep: true });
  const closed = new Promise((resolve) => feed.res.on('close', resolve).on('error', () => undefined));

  streams[0].destroy();
  assert.notEqual(await Promise.race([closed.then(() => 'closed'), wait(2000).then(() => 'still open')]), 'still open');
});

test('an open stream keeps a sandbox running; a passive one only while something happens', async () => {
  const { api, sandboxes, streams, pass } = await rig();
  await api('install/start', { method: 'POST' });
  await api('hidden/start', { method: 'POST' });

  const install = await api('install/agent/exec/x/stream', { keep: true });
  const hidden = await api('hidden/agent/events?passive=1', { keep: true });

  pass(19 * MINUTE);
  streams[1].write(': ping\n\n');
  await wait(20);
  pass(2 * MINUTE);
  assert.deepEqual(await sandboxes.reapIdle(), ['hidden']);

  // Its owner gone, the first one has a full idle period left.
  install.close();
  await wait(20);
  pass(19 * MINUTE);
  assert.deepEqual(await sandboxes.reapIdle(), []);
  pass(2 * MINUTE);
  assert.deepEqual(await sandboxes.reapIdle(), ['install']);
  hidden.close();
});

test('output on a passive stream counts as use', async () => {
  const { api, sandboxes, streams, pass } = await rig();
  await api('abc/start', { method: 'POST' });
  const stream = await api('abc/agent/exec/x/stream?passive=1', { keep: true });

  pass(19 * MINUTE);
  streams[0].write('data: {"type":"output","data":"compiling"}\n\n');
  await wait(20);
  pass(2 * MINUTE);
  assert.deepEqual(await sandboxes.reapIdle(), []);
  stream.close();
});

test('a build left running may finish, but not forever', async () => {
  const { api, sandboxes, pass } = await rig({ agentReply: () => Response.json({ busy: true }) });
  await api('abc/start', { method: 'POST' });

  pass(21 * MINUTE);
  assert.deepEqual(await sandboxes.reapIdle(), []);
  pass(100 * MINUTE);
  assert.deepEqual(await sandboxes.reapIdle(), ['abc']);
});

test('a live reload socket wakes the sandbox, passes the app’s cookies only, and alone does not keep it up', async () => {
  const { port, ports, docker, sandboxes, pass } = await rig();
  const socket = net.connect(port, '127.0.0.1');
  let got = '';
  socket.on('data', (chunk) => (got += chunk));
  socket.write(
    `GET /hmr HTTP/1.1\r\nHost: abc--${ports.app}--preview.${DOMAIN}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nCookie: ${previewCookie('abc')}; theme=dark\r\n\r\n`,
  );

  for (let i = 0; i < 50 && !got.includes('\r\n\r\n'); i += 1) {
    await wait(10);
  }

  assert.match(got, /^HTTP\/1\.1 101/);
  assert.equal(got.split('\r\n\r\n')[1], 'theme=dark');
  assert.equal(docker.count('start'), 1);

  pass(19 * MINUTE);
  socket.write('x'.repeat(500));
  await wait(20);
  pass(2 * MINUTE);
  assert.deepEqual(await sandboxes.reapIdle(), []);

  pass(19 * MINUTE);
  socket.write('ping');
  await wait(20);
  assert.deepEqual(await sandboxes.reapIdle(), ['abc']);
  socket.destroy();
});

test('a page load of many files asks Docker once, and one start serves them all', async () => {
  const { preview, docker } = await rig({ startMs: 30 });
  const answers = await Promise.all(Array.from({ length: 60 }, () => preview('abc', '/x.js', { page: false })));

  assert.ok(answers.every((answer) => answer.text === 'the app'));
  assert.equal(docker.count('start'), 1);

  const before = docker.calls.length;
  await Promise.all(Array.from({ length: 60 }, () => preview('abc', '/y.js', { page: false })));
  assert.equal(docker.calls.length, before);
});

/* ---------- capacity ---------- */

test('starts at the same moment never go over the limit', async () => {
  const { sandboxes, docker } = await rig({ startMs: 5, maxRunning: 3 });
  const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => sandboxes.ensure(`box-${i}`)));
  const refused = results.filter((result) => result.status === 'rejected');

  assert.equal(docker.running().length, 3);
  assert.equal(docker.most(), 3);
  assert.equal(refused.length, 7);
  assert.ok(refused.every((result) => result.reason.code === 'at_capacity' && result.reason.status === 503));
  assert.match(refused[0].reason.message, /number 1 in line/);
  assert.match(refused[6].reason.message, /number 7 in line/);
});

test('a free slot goes to whoever waited longest, unless they left', async () => {
  const { sandboxes, pass } = await rig({ maxRunning: 1 });
  const full = { code: 'at_capacity' };
  await sandboxes.ensure('first');
  await assert.rejects(sandboxes.ensure('second'), full);
  await wait(2);
  await assert.rejects(sandboxes.ensure('third'), full);
  await sandboxes.stop('first');

  await assert.rejects(sandboxes.ensure('third'), /number 2 in line/);
  await sandboxes.ensure('second');
  await sandboxes.stop('second');

  await assert.rejects(Promise.all([sandboxes.ensure('third'), sandboxes.ensure('fourth')]), full);
  pass(MINUTE);
  await sandboxes.stop('third');
  await sandboxes.ensure('fifth');
});

test('a page in line says so and tries again', async () => {
  const { sandboxes, preview } = await rig({ maxRunning: 1 });
  await sandboxes.ensure('first');

  const page = await preview('second');
  assert.equal(page.status, 503);
  assert.match(page.text, /All preview slots are busy/);
  assert.equal(page.headers['retry-after'], '8');
});

test('when full, the longest unused sandbox nobody has open makes room', async () => {
  const { sandboxes, docker, pass } = await rig({ maxRunning: 3 });
  await sandboxes.ensure('watched');
  const release = sandboxes.hold('watched', { passive: true });
  await sandboxes.ensure('older');
  pass(MINUTE);
  await sandboxes.ensure('newer');

  // Nobody is idle for long enough yet.
  pass(2 * MINUTE);
  await assert.rejects(sandboxes.ensure('next'), { code: 'at_capacity' });

  pass(10 * MINUTE);
  await sandboxes.ensure('next');
  assert.deepEqual(docker.running().sort(), ['newer', 'next', 'watched']);

  // The last one is open in a tab: it stays, however long it was idle.
  pass(10 * MINUTE);
  await sandboxes.ensure('again');
  await sandboxes.hold('next');
  await sandboxes.hold('again');
  pass(60 * MINUTE);
  await assert.rejects(sandboxes.ensure('more'), { code: 'at_capacity' });
  assert.ok(docker.running().includes('watched'));
  release();
});

for (const [name, agentReply] of [
  ['with a build running', () => Response.json({ busy: true })],
  ['whose older image cannot say if it is building', () => Response.json({ processes: [] })],
  ['that does not answer', () => Promise.reject(new Error('no answer'))],
]) {
  test(`a sandbox ${name} is never evicted`, async () => {
    const { sandboxes, docker, pass } = await rig({ maxRunning: 1, agentReply });
    await sandboxes.ensure('first');
    pass(10 * MINUTE);
    await assert.rejects(sandboxes.ensure('second'), { code: 'at_capacity' });
    assert.deepEqual(docker.running(), ['first']);
  });
}

test('someone coming back while the eviction is decided keeps the sandbox', async () => {
  let back = () => undefined;
  const { sandboxes, docker, pass } = await rig({
    maxRunning: 1,
    agentReply: () => {
      back();
      return Response.json({ busy: false });
    },
  });
  await sandboxes.ensure('first');
  back = () => sandboxes.touch('first');
  pass(10 * MINUTE);
  await assert.rejects(sandboxes.ensure('second'), { code: 'at_capacity' });
  assert.deepEqual(docker.running(), ['first']);
});

test('sandboxes from before a runner restart are not evicted before a full wait', async () => {
  const { sandboxes, docker, pass } = await rig({ maxRunning: 1 });
  docker.seed('old');
  await assert.rejects(sandboxes.ensure('next'), { code: 'at_capacity' });
  pass(6 * MINUTE);
  await sandboxes.ensure('next');
  assert.deepEqual(docker.running(), ['next']);
});

/* ---------- live reload ---------- */

test('Next.js sees its live reload as local; everything else keeps its origin', () => {
  const host = `abc--3000--preview.${DOMAIN}`;
  const from = (url, origin) => appOrigin({ url, headers: { host, origin } }, 3000);

  assert.equal(from('/_next/webpack-hmr', `https://${host}`), 'http://localhost:3000');
  assert.equal(from('/_next/webpack-hmr', 'https://evil.test'), 'https://evil.test');
  assert.equal(from('/api/save', `https://${host}`), `https://${host}`);
  assert.equal(from('/_next/webpack-hmr', undefined), undefined);
});
