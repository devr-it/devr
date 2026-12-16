/*
 * End to end against real Docker: the runner container, two sandboxes, a preview, isolation.
 * Runs only with DEVR_DOCKER_TESTS=1 (builds both images; takes a minute or two).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const enabled = process.env.DEVR_DOCKER_TESTS === '1';
const SECRET = 'r'.repeat(48);
const PORT = 7179;
const RUNNER = 'devr-runner-itest';
const DOMAIN = 'preview.test';
const here = path.dirname(fileURLToPath(import.meta.url));
const docker = (...args) =>
  execFileSync('docker', args, { cwd: path.join(here, '..'), encoding: 'utf8', stdio: 'pipe' });

function call(method, url, { body, host, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      `http://127.0.0.1:${PORT}${url}`,
      {
        method,
        headers: {
          ...(host ? { Host: host } : { Authorization: `Bearer ${SECRET}` }),
          ...(payload ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
      },
      (res) => {
        let text = '';
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => {
          let json = null;

          try {
            json = JSON.parse(text);
          } catch {
            // not JSON
          }

          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

async function run(id, command) {
  const started = await call('POST', `/sandboxes/${id}/agent/exec`, { body: { command } });

  for (let i = 0; i < 100; i += 1) {
    const state = await call('GET', `/sandboxes/${id}/agent/exec/${started.json.id}`);

    if (state.json.status === 'exited') {
      return state.json.exitCode;
    }

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error(`timed out: ${command}`);
}

before(async () => {
  if (!enabled) {
    return;
  }

  docker('build', '-q', '-f', 'image/Dockerfile', '-t', 'devr-sandbox:itest', '.');
  docker('build', '-q', '-f', 'runner/Dockerfile', '-t', 'devr-sandbox-runner:itest', '.');
  docker('rm', '-f', RUNNER);
  docker(
    // As in production: the host's network, attached to no sandbox network.
    'run',
    '-d',
    '--name',
    RUNNER,
    '--network',
    'host',
    '-v',
    '/var/run/docker.sock:/var/run/docker.sock',
    '-e',
    `PORT=${PORT}`,
    '-e',
    `SANDBOX_RUNNER_SECRET=${SECRET}`,
    '-e',
    'SANDBOX_IMAGE=devr-sandbox:itest',
    '-e',
    `SANDBOX_PREVIEW_DOMAIN=${DOMAIN}`,
    'devr-sandbox-runner:itest',
  );

  for (let i = 0; i < 50; i += 1) {
    try {
      if ((await call('GET', '/health')).status === 200) {
        return;
      }
    } catch {
      // starting
    }

    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  throw new Error('runner did not start');
});

after(async () => {
  if (!enabled) {
    return;
  }

  for (const id of ['itest-a', 'itest-b']) {
    await call('DELETE', `/sandboxes/${id}`).catch(() => undefined);
  }

  docker('rm', '-f', RUNNER);
});

test('a project runs in its own sandbox and is served through its preview link', { skip: !enabled }, async () => {
  assert.equal(
    (await call('POST', '/sandboxes/itest-a/start', { body: { memoryMb: 512, cpus: 1 } })).json.status,
    'running',
  );

  const server = "require('http').createServer((q, s) => s.end('hello from ' + q.url)).listen(3000)";
  assert.equal(
    (await call('PUT', '/sandboxes/itest-a/agent/file', { body: { path: 'server.js', content: server } })).status,
    200,
  );
  await call('POST', '/sandboxes/itest-a/agent/exec', { body: { command: 'node server.js' } });

  for (let i = 0; i < 50 && !(await call('GET', '/sandboxes/itest-a/agent/ports')).json.ports.includes(3000); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  const host = `itest-a--preview.${DOMAIN}`;
  assert.equal((await call('GET', '/', { host })).status, 403);

  const link = new URL((await call('POST', '/sandboxes/itest-a/preview-link', { body: { path: '/hi' } })).json.url);
  const opened = await call('GET', `${link.pathname}${link.search}`, { host });
  assert.equal(opened.status, 302);

  const cookie = opened.headers['set-cookie'][0].split(';')[0];
  const page = await call('GET', '/hi', { host, headers: { Cookie: cookie } });
  assert.equal(page.text, 'hello from /hi');
});

test('sandboxes cannot reach each other, and run locked down', { skip: !enabled }, async () => {
  await call('POST', '/sandboxes/itest-b/start', { body: { memoryMb: 512, cpus: 1 } });

  // From A, B's agent is unreachable (separate networks), by name or by address.
  const b = JSON.parse(docker('inspect', 'devr-sb-itest-b'))[0].NetworkSettings.Networks['devr-sb-itest-b'].IPAddress;
  assert.notEqual(await run('itest-a', 'curl -s -m 3 http://devr-sb-itest-b:7070/health'), 0);
  assert.notEqual(await run('itest-a', `curl -s -m 3 http://${b}:7070/health`), 0);

  // Not root, read-only system, no extra privileges.
  assert.equal(await run('itest-a', 'test "$(id -u)" = 1000'), 0);
  assert.notEqual(await run('itest-a', 'touch /usr/local/bin/x'), 0);
  assert.equal(await run('itest-a', 'grep -q "^NoNewPrivs:[[:space:]]*1" /proc/self/status'), 0);
  assert.equal(await run('itest-a', 'grep -q "^CapEff:[[:space:]]*0000000000000000" /proc/self/status'), 0);
});

test('files survive a stop; destroy removes everything', { skip: !enabled }, async () => {
  await call('PUT', '/sandboxes/itest-b/agent/file', { body: { path: 'keep.txt', content: 'kept' } });
  assert.equal((await call('POST', '/sandboxes/itest-b/stop')).json.status, 'stopped');

  // Using it again wakes it with the same files.
  assert.equal((await call('GET', '/sandboxes/itest-b/agent/file?path=keep.txt')).json.content, 'kept');

  assert.equal((await call('DELETE', '/sandboxes/itest-b')).json.status, 'absent');
  assert.equal((await call('GET', '/sandboxes/itest-b')).json.status, 'absent');
  assert.match(docker('volume', 'ls', '-q'), /^(?![\s\S]*devr-ws-itest-b)/);
});
