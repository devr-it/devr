/*
 * End to end against real Docker: the runner container, two sandboxes, a preview, isolation.
 * Runs only with DEVR_DOCKER_TESTS=1 (builds both images; takes a few minutes).
 * DEVR_DOCKER_TESTS_TAG and _PORT keep it apart from another run on the same Docker.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const enabled = process.env.DEVR_DOCKER_TESTS === '1';
const SECRET = 'r'.repeat(48);
const TAG = process.env.DEVR_DOCKER_TESTS_TAG || 'itest';
const PORT = Number(process.env.DEVR_DOCKER_TESTS_PORT) || 7179;
const RUNNER = `devr-runner-${TAG}`;
const A = `${TAG}-a`;
const B = `${TAG}-b`;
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

async function until(check, what, tries = 100) {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  throw new Error(`timed out: ${what}`);
}

async function run(id, command) {
  const started = await call('POST', `/sandboxes/${id}/agent/exec`, { body: { command } });

  for (let i = 0; i < 1200; i += 1) {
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

  docker('build', '-q', '-f', 'image/Dockerfile', '-t', `devr-sandbox:${TAG}`, '.');
  docker('build', '-q', '-f', 'runner/Dockerfile', '-t', `devr-sandbox-runner:${TAG}`, '.');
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
    `SANDBOX_IMAGE=devr-sandbox:${TAG}`,
    '-e',
    `SANDBOX_PREVIEW_DOMAIN=${DOMAIN}`,
    `devr-sandbox-runner:${TAG}`,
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

  for (const id of [A, B]) {
    await call('DELETE', `/sandboxes/${id}`).catch(() => undefined);
  }

  docker('rm', '-f', RUNNER);
});

test('a project runs in its own sandbox and is served through its preview link', { skip: !enabled }, async () => {
  assert.equal(
    (await call('POST', `/sandboxes/${A}/start`, { body: { memoryMb: 512, cpus: 1 } })).json.status,
    'running',
  );

  const server = "require('http').createServer((q, s) => s.end('hello from ' + q.url)).listen(3000)";
  assert.equal(
    (await call('PUT', `/sandboxes/${A}/agent/file`, { body: { path: 'server.js', content: server } })).status,
    200,
  );
  await call('POST', `/sandboxes/${A}/agent/exec`, { body: { command: 'node server.js' } });

  for (let i = 0; i < 50 && !(await call('GET', `/sandboxes/${A}/agent/ports`)).json.ports.includes(3000); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  const host = `${A}--preview.${DOMAIN}`;
  assert.equal((await call('GET', '/', { host })).status, 403);

  const link = new URL((await call('POST', `/sandboxes/${A}/preview-link`, { body: { path: '/hi' } })).json.url);
  const opened = await call('GET', `${link.pathname}${link.search}`, { host });
  assert.equal(opened.status, 302);

  const cookie = opened.headers['set-cookie'][0].split(';')[0];
  const page = await call('GET', '/hi', { host, headers: { Cookie: cookie } });
  assert.equal(page.text, 'hello from /hi');
});

test('sandboxes cannot reach each other, and run locked down', { skip: !enabled }, async () => {
  await call('POST', `/sandboxes/${B}/start`, { body: { memoryMb: 512, cpus: 1 } });

  // From A, B's agent is unreachable (separate networks), by name or by address.
  const b = JSON.parse(docker('inspect', `devr-sb-${B}`))[0].NetworkSettings.Networks[`devr-sb-${B}`].IPAddress;
  assert.notEqual(await run(A, `curl -s -m 3 http://devr-sb-${B}:7070/health`), 0);
  assert.notEqual(await run(A, `curl -s -m 3 http://${b}:7070/health`), 0);

  // Not root, read-only system, no extra privileges.
  assert.equal(await run(A, 'test "$(id -u)" = 1000'), 0);
  assert.notEqual(await run(A, 'touch /usr/local/bin/x'), 0);
  assert.equal(await run(A, 'grep -q "^NoNewPrivs:[[:space:]]*1" /proc/self/status'), 0);
  assert.equal(await run(A, 'grep -q "^CapEff:[[:space:]]*0000000000000000" /proc/self/status'), 0);
});

test('files survive a stop; destroy removes everything', { skip: !enabled }, async () => {
  await call('PUT', `/sandboxes/${B}/agent/file`, { body: { path: 'keep.txt', content: 'kept' } });
  assert.equal((await call('POST', `/sandboxes/${B}/stop`)).json.status, 'stopped');

  // Using it again wakes it with the same files.
  assert.equal((await call('GET', `/sandboxes/${B}/agent/file?path=keep.txt`)).json.content, 'kept');

  assert.equal((await call('DELETE', `/sandboxes/${B}`)).json.status, 'absent');
  assert.equal((await call('GET', `/sandboxes/${B}`)).json.status, 'absent');
  assert.match(docker('volume', 'ls', '-q'), new RegExp(`^(?![\\s\\S]*devr-ws-${B})`));
});

test('a paused sandbox is not woken by watching, and starts its app again when used', { skip: !enabled }, async () => {
  const exec = `/sandboxes/${A}/agent/exec`;
  await run(A, 'pkill -f "[n]ode server.js"; true');
  await call('POST', exec, { body: { command: 'node server.js', purpose: 'run' } });
  await until(async () => (await call('GET', `/sandboxes/${A}/agent/ports`)).json.ports?.includes(3000), 'the app');
  assert.equal((await call('GET', exec)).json.busy, false);

  await call('POST', `/sandboxes/${A}/stop`);
  assert.equal((await call('GET', `/sandboxes/${A}/agent/events`)).json.code, 'stopped');
  assert.equal((await call('POST', `/sandboxes/${A}/touch`)).json.status, 'stopped');
  assert.equal((await call('GET', `/sandboxes/${A}`)).json.status, 'stopped');

  // Opening the preview wakes it; the page retries until the app answers.
  const host = `${A}--3000--preview.${DOMAIN}`;
  const link = new URL((await call('POST', `/sandboxes/${A}/preview-link`, { body: { port: 3000 } })).json.url);
  const cookie = (await call('GET', `${link.pathname}${link.search}`, { host })).headers['set-cookie'][0].split(';')[0];
  const open = () => call('GET', '/again', { host, headers: { Cookie: cookie, Accept: 'text/html' } });
  const first = await open();
  assert.ok(first.text === 'hello from /again' || /Starting your app/.test(first.text), first.text.slice(0, 200));
  await until(async () => (await open()).text === 'hello from /again', 'the app after a pause');
});

test('a terminal is busy only while something runs in it', { skip: !enabled }, async () => {
  const exec = `/sandboxes/${A}/agent/exec`;
  const shell = 'script -qfec "bash --noprofile --rcfile /opt/devr-agent/shell.bashrc -i" /dev/null';
  const { id } = (await call('POST', exec, { body: { command: shell, purpose: 'terminal' } })).json;
  const busy = async () => (await call('GET', exec)).json.busy;

  await until(async () => (await busy()) === false, 'an idle terminal');
  await call('POST', `${exec}/${id}/input`, { body: { data: 'sleep 5\n' } });
  await until(busy, 'a working terminal', 20);
  await until(async () => (await busy()) === false, 'the terminal to be idle again');
  await call('POST', `${exec}/${id}/kill`);
});

test('packages install into the project, their caches on its volume', { skip: !enabled }, async () => {
  assert.equal(await run(A, 'test "$(npm config get cache)" = /workspace/.cache/npm'), 0);
  assert.equal(await run(A, 'command -v cc && command -v pg_config && command -v psql'), 0);

  // pip makes the project's environment on first use; python finds the package right after.
  assert.equal(await run(A, 'pip install -q idna && python -c "import idna" && test -d /workspace/.venv'), 0);
  assert.equal(await run(A, 'python3 -c "import idna" && pip3 --version'), 0);
  assert.equal(await run(A, 'git init -q . && ! git status --porcelain | grep -E "\\.venv|\\.cache"; rm -rf .git'), 0);
  assert.equal(
    (await call('GET', `/sandboxes/${A}/agent/files`)).json.entries.some((e) => /^\.(venv|cache)/.test(e.path)),
    false,
  );
});
