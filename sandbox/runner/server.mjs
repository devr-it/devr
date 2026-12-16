import { createHmac, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { AGENT_PORT, checkId, RunnerError } from './sandboxes.mjs';

const PREVIEW_PARAM = '__devr_preview';
const PREVIEW_TTL_SECONDS = 12 * 60 * 60;
const OPEN_PATH = '/__devr/open';

function same(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/** `<exp>.<sig>`: lets a browser see one project's preview until `exp`. */
export function previewToken(secret, id, expiresAt) {
  const sig = createHmac('sha256', secret).update(`preview:${id}:${expiresAt}`).digest('base64url');
  return `${expiresAt}.${sig}`;
}

export function checkPreviewToken(secret, id, token, nowSeconds = Math.floor(Date.now() / 1000)) {
  const [exp, sig] = String(token ?? '').split('.');
  const expiresAt = Number(exp);

  return (
    Number.isInteger(expiresAt) && expiresAt > nowSeconds && same(previewToken(secret, id, expiresAt), `${exp}.${sig}`)
  );
}

/** `<id>--preview.<domain>` (the app's first port) or `<id>--<port>--preview.<domain>`. */
export function parsePreviewHost(host, domain) {
  const name = String(host ?? '')
    .toLowerCase()
    .replace(/:\d+$/, '');

  if (!domain || !name.endsWith(`.${domain}`)) {
    return null;
  }

  const match = name.slice(0, -domain.length - 1).match(/^([a-z0-9][a-z0-9-]{2,62}?)(?:--(\d{2,5}))?--preview$/);

  if (!match) {
    return null;
  }

  const port = match[2] ? Number(match[2]) : null;

  return port !== null && (port < 1 || port > 65_535 || port === AGENT_PORT) ? null : { id: match[1], port };
}

function cookieValue(header, name) {
  for (const part of String(header ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');

    if (key === name) {
      return rest.join('=');
    }
  }

  return null;
}

const sendJson = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

async function readJson(req, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;

    if (size > limit) {
      throw new RunnerError(413, 'too_large', 'Request body is too large.');
    }

    chunks.push(chunk);
  }

  try {
    return size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  } catch {
    throw new RunnerError(400, 'bad_json', 'The body is not valid JSON.');
  }
}

/**
 * The app sees itself addressed as `localhost:<port>`, as on a developer's machine: dev servers
 * that only answer known hosts (Vite's allowedHosts, Webpack's allowedHosts) work unchanged. The
 * public preview address travels in X-Forwarded-Host / X-Forwarded-Proto for apps that need it.
 */
export function appHost(req, port) {
  return {
    host: `localhost:${port}`,
    'x-forwarded-host': String(req.headers.host ?? ''),
    'x-forwarded-proto': req.socket?.encrypted || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http',
  };
}

/** Forwards a request to `host:port`, streaming both ways (server-sent events included). */
function forward(req, res, { host, port, path, headers }) {
  const upstream = http.request({ host, port, method: req.method, path, headers }, (answer) => {
    res.writeHead(answer.statusCode ?? 502, answer.headers);
    answer.pipe(res);
  });

  upstream.on('error', () => {
    if (!res.headersSent) {
      sendJson(res, 502, { error: 'The sandbox did not answer.', code: 'unreachable' });
    } else {
      res.end();
    }
  });

  // Stop the upstream only if the person went away before the answer finished.
  res.on('close', () => !res.writableFinished && upstream.destroy());
  req.pipe(upstream);
}

const HOP = ['connection', 'keep-alive', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

function cleanHeaders(headers, drop = []) {
  const copy = { ...headers };

  for (const name of [...HOP, ...drop]) {
    delete copy[name];
  }

  return copy;
}

/**
 * The runner's HTTP side.
 *   Studio API (Authorization: Bearer <secret>):
 *     POST /sandboxes/:id/start, GET /sandboxes/:id, POST /sandboxes/:id/stop, DELETE /sandboxes/:id
 *     POST /sandboxes/:id/preview-link  → a link that opens the preview in a browser
 *     ANY  /sandboxes/:id/agent/...     → the sandbox agent (woken on demand)
 *   Previews: Host <id>--preview.<previewDomain>, after a preview link set its cookie.
 */
export function createRunnerServer({
  sandboxes,
  secret,
  previewDomain = '',
  // Local development only: e.g. http and 7171 for previews at http://<id>--preview.localhost:7171.
  previewScheme = 'https',
  previewPort = '',
  fetchImpl = fetch,
}) {
  if (!secret || secret.length < 32) {
    throw new Error('The runner secret must be at least 32 characters.');
  }

  const secure = (req) => req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket.encrypted);
  const cookieName = (req) => (secure(req) ? '__Host-devr_preview' : 'devr_preview');

  async function firstPort(id) {
    const response = await fetchImpl(`${await sandboxes.agentUrl(id)}/ports`, {
      headers: { Authorization: `Bearer ${sandboxes.agentToken(id)}` },
    });
    const { ports = [] } = response.ok ? await response.json() : {};

    return ports.find((port) => port !== AGENT_PORT) ?? null;
  }

  async function preview(req, res, target) {
    const url = new URL(req.url ?? '/', 'http://preview');
    const given = url.searchParams.get(PREVIEW_PARAM);

    if (given) {
      if (!checkPreviewToken(secret, target.id, given)) {
        return sendJson(res, 403, { error: 'This preview link has expired.', code: 'preview_expired' });
      }

      url.searchParams.delete(PREVIEW_PARAM);
      const cookie = [
        `${cookieName(req)}=${given}`,
        'Path=/',
        'HttpOnly',
        `Max-Age=${PREVIEW_TTL_SECONDS}`,
        ...(secure(req) ? ['Secure', 'SameSite=None'] : ['SameSite=Lax']),
      ];

      // The Studio opens a preview quietly first (no app request), then shows it.
      if (url.pathname === OPEN_PATH) {
        res.writeHead(204, { 'Set-Cookie': cookie.join('; '), 'Cache-Control': 'no-store' });
        return res.end();
      }

      res.writeHead(302, {
        Location: `${url.pathname}${url.search}`,
        'Set-Cookie': cookie.join('; '),
        'Cache-Control': 'no-store',
      });
      return res.end();
    }

    if (!checkPreviewToken(secret, target.id, cookieValue(req.headers.cookie, cookieName(req)))) {
      return sendJson(res, 403, { error: 'Open this preview from Devr.', code: 'preview_locked' });
    }

    await sandboxes.ensure(target.id);
    sandboxes.touch(target.id);

    const port = target.port ?? (await firstPort(target.id));

    if (!port) {
      return sendJson(res, 503, { error: 'The app is not running yet.', code: 'no_port' });
    }

    // The preview cookie is the runner's; the app never sees it.
    const headers = cleanHeaders(req.headers);
    const others = String(req.headers.cookie ?? '')
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part && !part.startsWith(`${cookieName(req)}=`));

    if (others.length) {
      headers.cookie = others.join('; ');
    } else {
      delete headers.cookie;
    }

    Object.assign(headers, appHost(req, port));

    return forward(req, res, { host: await sandboxes.host(target.id), port, path: req.url, headers });
  }

  async function api(req, res, url) {
    const header = req.headers.authorization ?? '';

    if (!header.startsWith('Bearer ') || !same(header.slice(7), secret)) {
      throw new RunnerError(401, 'unauthorized', 'A valid runner secret is required.');
    }

    const match = url.pathname.match(/^\/sandboxes\/([^/]+)(\/.*)?$/);

    if (!match) {
      throw new RunnerError(404, 'not_found', 'No such call.');
    }

    const id = checkId(match[1]);
    const rest = match[2] ?? '';

    if (rest === '/start' && req.method === 'POST') {
      return sendJson(res, 200, await sandboxes.ensure(id, await readJson(req)));
    }

    if (rest === '' && req.method === 'GET') {
      return sendJson(res, 200, await sandboxes.status(id));
    }

    if (rest === '/stop' && req.method === 'POST') {
      return sendJson(res, 200, await sandboxes.stop(id));
    }

    if (rest === '' && req.method === 'DELETE') {
      return sendJson(res, 200, await sandboxes.destroy(id));
    }

    if (rest === '/preview-link' && req.method === 'POST') {
      if (!previewDomain) {
        throw new RunnerError(501, 'no_preview_domain', 'Previews need SANDBOX_PREVIEW_DOMAIN.');
      }

      const { port, path = '/', open = false } = await readJson(req);
      const label = Number.isInteger(port) ? `${id}--${port}--preview` : `${id}--preview`;
      const expiresAt = Math.floor(Date.now() / 1000) + PREVIEW_TTL_SECONDS;
      const link = new URL(`${previewScheme}://${label}.${previewDomain}${previewPort ? `:${previewPort}` : ''}`);
      link.pathname = open ? OPEN_PATH : String(path).startsWith('/') ? String(path) : '/';
      link.searchParams.set(PREVIEW_PARAM, previewToken(secret, id, expiresAt));

      return sendJson(res, 200, {
        url: link.toString(),
        origin: link.origin,
        expiresAt: new Date(expiresAt * 1000).toISOString(),
      });
    }

    if (rest.startsWith('/agent/')) {
      await sandboxes.ensure(id);
      sandboxes.touch(id);

      return forward(req, res, {
        host: await sandboxes.host(id),
        port: AGENT_PORT,
        path: `${rest.slice('/agent'.length)}${url.search}`,
        headers: {
          ...cleanHeaders(req.headers, ['authorization', 'cookie', 'host']),
          authorization: `Bearer ${sandboxes.agentToken(id)}`,
        },
      });
    }

    throw new RunnerError(404, 'not_found', 'No such call.');
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://runner');

    try {
      const target = parsePreviewHost(req.headers.host, previewDomain);

      if (target) {
        return await preview(req, res, target);
      }

      if (url.pathname === '/health') {
        return sendJson(res, 200, { ok: true });
      }

      return await api(req, res, url);
    } catch (error) {
      if (res.headersSent) {
        return res.end();
      }

      if (error instanceof RunnerError) {
        return sendJson(res, error.status, { error: error.message, code: error.code });
      }

      console.error('[sandbox-runner]', error?.message ?? error);

      return sendJson(res, 500, { error: 'The sandbox runner could not do that.', code: 'internal' });
    }
  });

  // Live reload (Vite, Next.js) uses WebSockets: same preview rules, then the socket is joined.
  server.on('upgrade', async (req, socket, head) => {
    const refuse = (status) => {
      socket.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\n\r\n`);
    };

    try {
      const target = parsePreviewHost(req.headers.host, previewDomain);

      if (!target || !checkPreviewToken(secret, target.id, cookieValue(req.headers.cookie, cookieName(req)))) {
        return refuse(403);
      }

      const port = target.port ?? (await firstPort(target.id));

      if (!port) {
        return refuse(503);
      }

      sandboxes.touch(target.id);

      const upstream = net.connect(port, await sandboxes.host(target.id), () => {
        const lines = [`${req.method} ${req.url} HTTP/1.1`];

        const replaced = appHost(req, port);

        for (let index = 0; index < req.rawHeaders.length; index += 2) {
          const name = req.rawHeaders[index].toLowerCase();

          if (name !== 'cookie' && !(name in replaced)) {
            lines.push(`${req.rawHeaders[index]}: ${req.rawHeaders[index + 1]}`);
          }
        }

        for (const [name, value] of Object.entries(replaced)) {
          lines.push(`${name}: ${value}`);
        }

        upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
        upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });

      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
    } catch {
      refuse(500);
    }
  });

  return server;
}
