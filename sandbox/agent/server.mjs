import { timingSafeEqual } from 'node:crypto';
import { watch } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {
  describePaths,
  editFile,
  listFiles,
  makeDir,
  movePath,
  readFile,
  removePath,
  search,
  SKIPPED,
  writeFile,
  writeMany,
} from './files.mjs';
import { createLastRun } from './lastrun.mjs';
import { AgentError } from './paths.mjs';
import { watchPorts } from './ports.mjs';
import { createProcesses } from './procs.mjs';

export const VERSION = '1';
const MAX_BODY = 15 * 1024 * 1024;

function sameToken(given, expected) {
  const a = Buffer.from(String(given));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;

    if (size > MAX_BODY) {
      throw new AgentError(413, 'too_large', 'Request body is too large.');
    }

    chunks.push(chunk);
  }

  if (size === 0) {
    return {};
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AgentError(400, 'bad_json', 'The body is not valid JSON.');
  }
}

function openStream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': open\n\n');

  const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
  const closers = [() => clearInterval(ping)];
  // The response closing means the viewer went away (the request closes as soon as it is read).
  res.on('close', () => closers.forEach((close) => close()));

  return {
    send: (event) => res.write(`data: ${JSON.stringify(event)}\n\n`),
    end: () => res.end(),
    onClose: (close) => closers.push(close),
  };
}

/**
 * The agent inside a sandbox. `root` is the project folder; `token` is required on every call
 * except /health.
 */
export async function createAgent({ root, token, port = 7070, env = process.env }) {
  if (!token || token.length < 32) {
    throw new Error('The sandbox token must be at least 32 characters.');
  }

  await fs.mkdir(root, { recursive: true });

  const realRoot = await fs.realpath(root);
  const listeners = new Set();
  const broadcast = (event) => listeners.forEach((listener) => listener(event));

  // Commands started in the sandbox never see the agent's token.
  const commandEnv = { ...env };
  delete commandEnv.SANDBOX_TOKEN;

  const lastRun = createLastRun({ root: realRoot, token });
  const procs = createProcesses({ root: realRoot, baseEnv: commandEnv, onEvent: broadcast, lastRun });
  const ports = watchPorts({ ignore: [port], onChange: broadcast });

  // File changes, grouped briefly so a burst (an install, a formatter) arrives as one event.
  let pending = new Set();
  let flush = null;
  let watcher = null;

  try {
    watcher = watch(realRoot, { recursive: true }, (_type, name) => {
      if (
        !name ||
        String(name)
          .split(path.sep)
          .some((part) => SKIPPED.has(part))
      ) {
        return;
      }

      pending.add(String(name).split(path.sep).join('/'));
      flush ??= setTimeout(async () => {
        const paths = [...pending].slice(0, 500);
        const more = pending.size > 500;
        pending = new Set();
        flush = null;
        broadcast({ type: 'files', paths, more, changes: await describePaths(realRoot, paths) });
      }, 150);
    });
  } catch {
    // Without recursive watching the builder still sees every change it makes itself.
  }

  async function route(req, res, url) {
    const { pathname, searchParams } = url;
    const method = req.method;

    if (pathname === '/files') {
      if (method === 'GET') {
        const depth = Number(searchParams.get('depth'));
        return send(
          res,
          200,
          await listFiles(realRoot, searchParams.get('dir') ?? '.', {
            depth: Number.isInteger(depth) && depth > 0 ? depth : Infinity,
          }),
        );
      }

      if (method === 'PUT') {
        return send(res, 200, await writeMany(realRoot, (await readJson(req)).files));
      }
    }

    if (method === 'POST' && pathname === '/mkdir') {
      return send(res, 200, await makeDir(realRoot, (await readJson(req)).path));
    }

    if (pathname === '/file') {
      if (method === 'GET') {
        return send(res, 200, await readFile(realRoot, searchParams.get('path')));
      }

      if (method === 'PUT') {
        const body = await readJson(req);
        return send(res, 200, await writeFile(realRoot, body.path, body.content, body.encoding));
      }

      if (method === 'DELETE') {
        return send(res, 200, await removePath(realRoot, searchParams.get('path')));
      }
    }

    if (method === 'POST' && pathname === '/edit') {
      const body = await readJson(req);
      return send(res, 200, await editFile(realRoot, body.path, body.edits));
    }

    if (method === 'POST' && pathname === '/move') {
      const body = await readJson(req);
      return send(res, 200, await movePath(realRoot, body.from, body.to));
    }

    if (method === 'POST' && pathname === '/search') {
      return send(res, 200, await search(realRoot, await readJson(req)));
    }

    if (pathname === '/exec') {
      if (method === 'POST') {
        return send(res, 200, await procs.start(await readJson(req)));
      }

      if (method === 'GET') {
        return send(res, 200, { processes: procs.list(), busy: await procs.busy() });
      }
    }

    const exec = pathname.match(/^\/exec\/([0-9a-f-]{36})(?:\/(stream|input|kill))?$/);

    if (exec) {
      const [, id, action] = exec;

      if (!action && method === 'GET') {
        return send(res, 200, procs.summary(id));
      }

      if (action === 'stream' && method === 'GET') {
        procs.summary(id);

        const stream = openStream(req, res);
        const stop = procs.follow(id, (event) => {
          stream.send(event);

          if (event.type === 'exit') {
            stream.end();
          }
        });

        stream.onClose(stop);

        return undefined;
      }

      if (action === 'input' && method === 'POST') {
        return send(res, 200, procs.input(id, (await readJson(req)).data));
      }

      if (action === 'kill' && method === 'POST') {
        return send(res, 200, procs.stop(id));
      }
    }

    if (method === 'GET' && pathname === '/ports') {
      return send(res, 200, { ports: ports.current() });
    }

    if (method === 'GET' && pathname === '/events') {
      const stream = openStream(req, res);
      listeners.add(stream.send);
      stream.onClose(() => listeners.delete(stream.send));
      stream.send({ type: 'hello', ports: ports.current(), processes: procs.list() });

      return undefined;
    }

    throw new AgentError(404, 'not_found', 'No such call.');
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://agent');

    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        return send(res, 200, { ok: true, version: VERSION });
      }

      const header = req.headers.authorization ?? '';

      if (!header.startsWith('Bearer ') || !sameToken(header.slice(7), token)) {
        throw new AgentError(401, 'unauthorized', 'A valid sandbox token is required.');
      }

      return await route(req, res, url);
    } catch (error) {
      if (res.headersSent) {
        return res.end();
      }

      if (error instanceof AgentError) {
        return send(res, error.status, { error: error.message, code: error.code });
      }

      console.error('[sandbox-agent]', error?.message ?? error);

      return send(res, 500, { error: 'The sandbox could not do that.', code: 'internal' });
    }
  });

  return {
    server,
    root: realRoot,
    listen: () => new Promise((resolve) => server.listen(port, '0.0.0.0', () => resolve(server.address().port))),
    /**
     * Starts the app's server again after the sandbox was stopped: the command last started as
     * one here, through the same path (and limits) as any other command.
     */
    resume: async () => {
      const last = await lastRun.read();

      return last ? procs.start({ ...last, purpose: 'run' }).catch(() => null) : null;
    },
    close: async () => {
      await lastRun.settled();
      procs.stopAll();
      ports.stop();
      watcher?.close();
      clearTimeout(flush);
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
