import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { listFiles } from './files.mjs';
import { parseListening, watchPorts } from './ports.mjs';
import { runsSomething } from './procs.mjs';
import { createAgent } from './server.mjs';

const TOKEN = 't'.repeat(40);
let agent;
let base;
let root;
let outside;

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'devr-agent-'));
  outside = await fs.mkdtemp(path.join(os.tmpdir(), 'devr-outside-'));
  agent = await createAgent({ root, token: TOKEN, port: 0, env: { ...process.env, SANDBOX_TOKEN: TOKEN } });
  base = `http://127.0.0.1:${await agent.listen()}`;
});

after(async () => {
  await agent.close();
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(outside, { recursive: true, force: true });
});

async function call(method, url, body, token = TOKEN) {
  const response = await fetch(base + url, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  return { status: response.status, json: await response.json() };
}

/** Reads server-sent events until `done(event)` is true. */
async function events(url, done, timeoutMs = 10_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const response = await fetch(base + url, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    signal: controller.signal,
  });
  const seen = [];
  let buffer = '';

  try {
    for await (const chunk of response.body) {
      buffer += Buffer.from(chunk).toString('utf8');

      let end;

      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);

        if (block.startsWith('data: ')) {
          const event = JSON.parse(block.slice(6));
          seen.push(event);

          if (done(event)) {
            return seen;
          }
        }
      }
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
  }

  return seen;
}

test('health is open; everything else needs the token', async () => {
  assert.deepEqual((await call('GET', '/health', undefined, null)).json, { ok: true, version: '1' });
  assert.equal((await call('GET', '/files', undefined, null)).status, 401);
  assert.equal((await call('GET', '/files', undefined, 'x'.repeat(40))).status, 401);
});

test('write, read, list, edit, move, delete', async () => {
  assert.equal(
    (await call('PUT', '/file', { path: 'src/app.js', content: 'const a = 1;\nconst b = 2;\n' })).status,
    200,
  );

  const read = await call('GET', '/file?path=src/app.js');
  assert.equal(read.json.content, 'const a = 1;\nconst b = 2;\n');
  assert.equal(read.json.encoding, 'utf8');

  await fs.mkdir(path.join(root, 'node_modules/x'), { recursive: true });
  const list = await call('GET', '/files');
  assert.deepEqual(
    list.json.entries.map((entry) => entry.path),
    ['src', 'src/app.js'],
  );

  const edited = await call('POST', '/edit', {
    path: 'src/app.js',
    edits: [{ old: 'const b = 2;', new: 'const b = 3;' }],
  });
  assert.equal(edited.status, 200);
  assert.match((await call('GET', '/file?path=src/app.js')).json.content, /const b = 3;/);

  const missing = await call('POST', '/edit', { path: 'src/app.js', edits: [{ old: 'nope', new: 'x' }] });
  assert.equal(missing.json.code, 'edit_not_found');

  const ambiguous = await call('POST', '/edit', { path: 'src/app.js', edits: [{ old: 'const', new: 'let' }] });
  assert.equal(ambiguous.json.code, 'edit_ambiguous');

  assert.equal((await call('POST', '/move', { from: 'src/app.js', to: 'lib/app.js' })).status, 200);
  assert.equal((await call('GET', '/file?path=lib/app.js')).status, 200);
  assert.equal((await call('DELETE', '/file?path=lib')).status, 200);
  assert.equal((await call('GET', '/file?path=lib/app.js')).status, 404);
  assert.equal((await call('DELETE', '/file?path=.')).json.code, 'root');
});

test('one folder at a time, folders, and many files at once', async () => {
  await call('PUT', '/files', {
    files: [
      { path: 'pkg/a.txt', content: 'a' },
      { path: 'pkg/empty', type: 'dir' },
      { path: 'pkg/node_modules/x/i.js', content: 'x' },
    ],
  });
  assert.equal((await call('POST', '/mkdir', { path: 'pkg/made/deep' })).status, 200);

  const one = await call('GET', '/files?dir=pkg&depth=1');
  assert.deepEqual(
    one.json.entries.map((entry) => `${entry.type}:${entry.path}`),
    ['file:pkg/a.txt', 'dir:pkg/empty', 'dir:pkg/made', 'dir:pkg/node_modules'],
  );

  await call('DELETE', '/file?path=pkg');
});

test('binary files come back as base64', async () => {
  const bytes = Buffer.from([0, 1, 2, 255]);
  await call('PUT', '/file', { path: 'logo.bin', content: bytes.toString('base64'), encoding: 'base64' });

  const read = await call('GET', '/file?path=logo.bin');
  assert.equal(read.json.encoding, 'base64');
  assert.deepEqual(Buffer.from(read.json.content, 'base64'), bytes);
});

test('nothing outside the project can be read or written', async () => {
  await fs.writeFile(path.join(outside, 'secret.txt'), 'secret');
  await fs.symlink(outside, path.join(root, 'escape'));

  assert.equal((await call('GET', '/file?path=../secret.txt')).json.code, 'outside');
  assert.equal((await call('GET', '/file?path=escape/secret.txt')).json.code, 'outside');
  assert.equal((await call('PUT', '/file', { path: 'escape/new.txt', content: 'x' })).json.code, 'outside');
  assert.equal((await call('POST', '/exec', { command: 'pwd', cwd: 'escape' })).json.code, 'outside');
  await assert.rejects(fs.access(path.join(outside, 'new.txt')));

  // An absolute path is read as a path inside the project, never the machine's.
  assert.equal((await call('GET', '/file?path=/etc/hostname')).status, 404);

  await fs.rm(path.join(root, 'escape'));
});

test('search finds text and regular expressions', async () => {
  await call('PUT', '/file', { path: 'a.txt', content: 'Hello world\nsecond line\n' });

  const plain = await call('POST', '/search', { query: 'hello' });
  assert.deepEqual(plain.json.matches, [{ path: 'a.txt', line: 1, text: 'Hello world' }]);

  const regex = await call('POST', '/search', { query: '^sec\\w+', regex: true });
  assert.equal(regex.json.matches[0].line, 2);

  assert.equal((await call('POST', '/search', { query: '(', regex: true })).json.code, 'bad_regex');
});

test('commands stream their output and exit code', async () => {
  const started = await call('POST', '/exec', { command: 'echo out; echo err >&2; exit 3' });
  assert.equal(started.json.status, 'running');

  const seen = await events(`/exec/${started.json.id}/stream`, (event) => event.type === 'exit');
  const text = (stream) =>
    seen
      .filter((event) => event.stream === stream)
      .map((event) => event.data)
      .join('');

  assert.equal(text('stdout'), 'out\n');
  assert.equal(text('stderr'), 'err\n');
  assert.equal(seen.at(-1).exitCode, 3);

  // Connecting after it finished still shows everything.
  const late = await events(`/exec/${started.json.id}/stream`, (event) => event.type === 'exit');
  assert.equal(late.at(-1).exitCode, 3);
});

test('a command never sees the agent token, and stopping it stops its children', async () => {
  const env = await call('POST', '/exec', { command: 'echo "token=${SANDBOX_TOKEN:-none}"' });
  const seen = await events(`/exec/${env.json.id}/stream`, (event) => event.type === 'exit');
  assert.match(seen.map((event) => event.data ?? '').join(''), /token=none/);

  const long = await call('POST', '/exec', { command: 'sleep 30 & sleep 30; wait' });
  await call('POST', `/exec/${long.json.id}/kill`);

  const ended = await events(`/exec/${long.json.id}/stream`, (event) => event.type === 'exit');
  assert.equal(ended.at(-1).signal, 'SIGTERM');
});

test('output arriving later keeps streaming to a viewer who is already connected', async () => {
  const started = await call('POST', '/exec', { command: 'echo first; sleep 1; echo second' });
  const seen = await events(`/exec/${started.json.id}/stream`, (event) => event.type === 'exit');

  assert.equal(
    seen
      .filter((event) => event.stream === 'stdout')
      .map((event) => event.data)
      .join(''),
    'first\nsecond\n',
  );
});

test('file changes and new ports arrive on the event stream', async () => {
  const waiting = events('/events', (event) => event.type === 'files' && event.paths.includes('watched.txt'));
  await new Promise((resolve) => setTimeout(resolve, 200));
  await call('PUT', '/file', { path: 'watched.txt', content: 'x' });

  const seen = await waiting;
  assert.equal(seen[0].type, 'hello');
  assert.deepEqual(
    seen.at(-1).changes.find((change) => change.path === 'watched.txt'),
    { path: 'watched.txt', kind: 'file' },
  );
});

test('stdin reaches the command', async () => {
  const started = await call('POST', '/exec', { command: 'read line; echo "got $line"' });
  await call('POST', `/exec/${started.json.id}/input`, { data: 'yes\n' });

  const seen = await events(`/exec/${started.json.id}/stream`, (event) => event.type === 'exit');
  assert.match(seen.map((event) => event.data ?? '').join(''), /got yes/);
});

test('listening ports are read from the kernel tables', () => {
  const tcp = [
    '  sl  local_address rem_address   st tx_queue rx_queue',
    '   0: 00000000:1F90 00000000:0000 0A 00000000:00000000',
    '   1: 0100007F:1B9E 00000000:0000 0A 00000000:00000000',
    '   2: 0100007F:D431 0100007F:1F90 01 00000000:00000000',
  ].join('\n');
  const tcp6 = [
    '  sl  local_address',
    '   0: 00000000000000000000000000000000:0BB8 00000000000000000000000000000000:0000 0A',
  ].join('\n');

  assert.deepEqual(parseListening(tcp, tcp6), [3000, 7070, 8080]);
});

test('the resolver Docker runs is not an app port', () => {
  const tcp = [
    '  sl  local_address',
    '   0: 0B00007F:86F9 00000000:0000 0A',
    '   1: 0100007F:1F90 00000000:0000 0A',
  ].join('\n');
  assert.deepEqual(parseListening(tcp), [8080]);
});

test('a server only on 127.0.0.1 is forwarded; the forwarder does not keep the port open', async () => {
  const header = '  sl  local_address rem_address st';
  let table = `${header}\n   0: 0100007F:1435 00000000:0000 0A`;
  const events = [];
  const forwarded = [];
  const watcher = watchPorts({
    intervalMs: 60_000,
    onChange: (event) => events.push(event),
    read: async () => [table, ''],
    addresses: () => ['172.20.0.2'],
    forwardPort: (port, addresses) => {
      forwarded.push([port, addresses]);
      return () => forwarded.push(['closed', port]);
    },
  });

  await watcher.tick();
  assert.deepEqual(forwarded, [[5173, ['172.20.0.2']]]);
  assert.deepEqual(watcher.current(), [5173]);

  // The app stopped; only the forwarder's socket (on the container address) remains.
  table = `${header}\n   0: 020014AC:1435 00000000:0000 0A`;
  await watcher.tick();
  assert.deepEqual(watcher.current(), []);
  assert.deepEqual(forwarded.at(-1), ['closed', 5173]);
  assert.deepEqual(
    events.map((event) => event.open),
    [true, false],
  );
  watcher.stop();
});

test('the loopback forwarder reaches a server listening only on ::1 (Vite under Node 18+)', async () => {
  const { connectLoopback } = await import('./ports.mjs');
  const { createServer } = await import('node:net');
  const server = createServer((socket) => socket.end('hi from ::1'));
  await new Promise((resolve) => server.listen(0, '::1', resolve));
  const { port } = server.address();

  const text = await new Promise((resolve, reject) => {
    connectLoopback(port, (upstream) => {
      if (!upstream) {
        reject(new Error('not reached'));
        return;
      }

      let got = '';
      upstream.on('data', (chunk) => (got += chunk));
      upstream.on('end', () => resolve(got));
    });
  });

  server.close();
  assert.equal(text, 'hi from ::1');
});

test('the loopback forwarder gives up cleanly when nothing listens', async () => {
  const { connectLoopback } = await import('./ports.mjs');
  const result = await new Promise((resolve) => connectLoopback(1, resolve));
  assert.equal(result, null);
});

test('each piece of output says where it starts, so a cut viewer can continue', async () => {
  const started = await call('POST', '/exec', { command: 'echo one; sleep 0.2; echo two' });
  const seen = await events(`/exec/${started.json.id}/stream`, (event) => event.type === 'exit');
  const pieces = seen.filter((event) => event.type === 'output');

  assert.deepEqual(
    pieces.map((event) => [event.at, event.data]),
    [
      [0, 'one\n'],
      [4, 'two\n'],
    ],
  );
});

test('a second start of the same app server gives the one that runs', async () => {
  const first = await call('POST', '/exec', { command: 'sleep 20', purpose: 'run' });
  const again = await call('POST', '/exec', { command: 'sleep 20 ', purpose: 'run' });
  const other = await call('POST', '/exec', { command: 'sleep 20' });

  assert.equal(again.json.id, first.json.id);
  assert.equal(again.json.reused, true);
  assert.notEqual(other.json.id, first.json.id);

  // Being stopped, it is not an answer any more.
  await call('POST', `/exec/${first.json.id}/kill`);
  const fresh = await call('POST', '/exec', { command: 'sleep 20', purpose: 'run' });
  assert.notEqual(fresh.json.id, first.json.id);

  await call('POST', `/exec/${fresh.json.id}/kill`);
  await call('POST', `/exec/${other.json.id}/kill`);
});

test('a task makes the sandbox busy; the app server does not', async () => {
  const until = async (busy) => {
    for (let i = 0; i < 40 && (await call('GET', '/exec')).json.busy !== busy; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    assert.equal((await call('GET', '/exec')).json.busy, busy);
  };

  await until(false);

  const server = await call('POST', '/exec', { command: 'sleep 20', purpose: 'run' });
  await until(false);

  const build = await call('POST', '/exec', { command: 'sleep 20' });
  await until(true);

  await call('POST', `/exec/${build.json.id}/kill`);
  await until(false);
  await call('POST', `/exec/${server.json.id}/kill`);
});

test('a terminal counts as busy only while something runs in it', () => {
  const shell = [
    { pid: 12, parent: 11, name: 'bash' },
    { pid: 11, parent: 10, name: 'script' },
    { pid: 10, parent: 1, name: 'sh' },
    { pid: 99, parent: 1, name: 'node' },
  ];

  assert.equal(runsSomething(shell, 10), false);
  assert.equal(runsSomething([{ pid: 13, parent: 12, name: 'npm install' }, ...shell], 10), true);
});

test('a woken sandbox starts its app server again, and only one that was started in it', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'devr-wake-'));
  const open = (token = TOKEN) => createAgent({ root: folder, token, port: 0 });
  const note = path.join(folder, '.cache/devr/run.json');
  const command = 'echo started >> runs.txt; sleep 20';
  const runs = async () => (await fs.readFile(path.join(folder, 'runs.txt'), 'utf8').catch(() => '')).trim();

  const start = async (port, body) =>
    (
      await fetch(`http://127.0.0.1:${port}/exec`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify(body),
      })
    ).json();

  const first = await open();
  const port = await first.listen();
  assert.equal(await first.resume(), null);
  await start(port, { command, purpose: 'run' });
  await start(port, { command: 'echo a task' });
  await new Promise((resolve) => setTimeout(resolve, 200));
  await first.close();
  assert.equal(await runs(), 'started');

  // Awake again: the server runs, and the Studio asking for it too does not start a second one.
  const second = await open();
  const resumed = await second.resume();
  assert.equal(resumed.command, command);
  assert.equal((await start(await second.listen(), { command, purpose: 'run' })).id, resumed.id);
  await new Promise((resolve) => setTimeout(resolve, 200));
  await second.close();
  assert.equal(await runs(), 'started\nstarted');

  // The same note in another project's sandbox (a copy, an import), or changed, is not run.
  const copy = await open('u'.repeat(40));
  assert.equal(await copy.resume(), null);
  await copy.close();

  await fs.writeFile(note, JSON.stringify({ ...JSON.parse(await fs.readFile(note, 'utf8')), command: 'echo other' }));
  const changed = await open();
  assert.equal(await changed.resume(), null);
  await changed.close();

  await fs.rm(folder, { recursive: true, force: true });
});

test('a listing skips a file that goes away while it is read', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'devr-list-'));
  await fs.writeFile(path.join(dir, 'kept.txt'), 'kept');
  await fs.writeFile(path.join(dir, 'gone.txt'), 'gone');

  const stat = fs.stat;
  t.mock.method(fs, 'stat', async (file) => {
    if (String(file).endsWith('gone.txt')) {
      throw Object.assign(new Error('gone'), { code: 'ENOENT' });
    }

    return stat(file);
  });

  const { entries } = await listFiles(dir);
  assert.deepEqual(entries, [{ path: 'kept.txt', type: 'file', size: 4 }]);
  await fs.rm(dir, { recursive: true, force: true });
});
