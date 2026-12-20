import { createHmac, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { sendPage, wantsPage } from './pages.mjs';
import { AGENT_PORT, checkId, RunnerError } from './sandboxes.mjs';

const PREVIEW_PARAM = '__devr_preview';
const PREVIEW_TTL_SECONDS = 12 * 60 * 60;
const OPEN_PATH = '/__devr/open';

/** How long a page waits for its sandbox before "Starting your app…" is shown instead. */
const PAGE_WAIT_MS = 1500;

/*
 * Agent calls that only make sense while the sandbox runs (its event feed, its commands, its
 * ports). They never start one: a tab left open would otherwise wake a paused sandbox forever.
 */
const NEEDS_RUNNING = /^\/agent\/(events|ports|exec|exec\/[^/]+(\/(stream|input|kill))?)$/;

/** Keepalives (a WebSocket ping, Vite's and Next.js's live reload heartbeats) are smaller than this. */
const KEEPALIVE_BYTES = 125;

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

const after = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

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

/**
 * Forwards a request to `host:port`, streaming both ways (server-sent events included).
 * `onAnswer(answer)` sees the response as it starts; `onFailure()` answers when nothing did.
 */
function forward(req, res, { host, port, path, headers, onAnswer, onFailure }) {
  const upstream = http.request({ host, port, method: req.method, path, headers }, (answer) => {
    onAnswer?.(answer);
    res.writeHead(answer.statusCode ?? 502, answer.headers);
    answer.pipe(res);

    // Cut short (the sandbox stopped, the app crashed): `pipe` would leave the viewer waiting
    // forever on a stream nobody writes to. Closing it tells them to look again.
    answer.on('error', () => undefined);
    answer.on('close', () => !answer.complete && res.destroy());
  });

  upstream.on('error', () => {
    if (!res.headersSent) {
      onFailure();
    } else {
      res.end();
    }
  });

  // Stop the upstream only if the person went away before the answer finished.
  res.on('close', () => !res.writableFinished && upstream.destroy());
  req.pipe(upstream);
}

const isEventStream = (answer) => String(answer.headers['content-type'] ?? '').startsWith('text/event-stream');

/** The app's own cookies: the preview cookie is the runner's and never reaches the app. */
function appCookies(req, ours) {
  return String(req.headers.cookie ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part && !part.startsWith(`${ours}=`))
    .join('; ');
}

/**
 * Next.js refuses its own live reload (and, in newer versions, its /_next/ files) to pages of
 * another host than `localhost` unless the project lists it. For those paths only, the preview's
 * own address is presented as the local one; any other origin is passed on as it is.
 */
export function appOrigin(req, port) {
  const { origin, host } = req.headers;

  if (!origin || !String(req.url ?? '').startsWith('/_next/')) {
    return origin;
  }

  try {
    return new URL(origin).host === host ? `http://localhost:${port}` : origin;
  } catch {
    return origin;
  }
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
 *     POST /sandboxes/:id/touch         → still in use (while a tab is visible); never starts it
 *     POST /sandboxes/:id/preview-link  → a link that opens the preview in a browser
 *     ANY  /sandboxes/:id/agent/...     → the sandbox agent (woken on demand, except NEEDS_RUNNING)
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
  agentPort = AGENT_PORT,
}) {
  if (!secret || secret.length < 32) {
    throw new Error('The runner secret must be at least 32 characters.');
  }

  const secure = (req) => req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket.encrypted);
  const cookieName = (req) => (secure(req) ? '__Host-devr_preview' : 'devr_preview');

  async function firstPort(id) {
    const response = await fetchImpl(`${await sandboxes.agentUrl(id)}/ports`, {
      headers: { Authorization: `Bearer ${sandboxes.agentToken(id)}` },
      signal: AbortSignal.timeout(5000),
    });
    const { ports = [] } = response.ok ? await response.json() : {};

    return ports.find((port) => port !== AGENT_PORT) ?? null;
  }

  async function preview(req, res, target) {
    const url = new URL(req.url ?? '/', 'http://preview');
    const given = url.searchParams.get(PREVIEW_PARAM);

    if (given) {
      if (!checkPreviewToken(secret, target.id, given)) {
        throw new RunnerError(403, 'preview_expired', 'This preview link has expired.');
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
      throw new RunnerError(403, 'preview_locked', 'Open this preview from Devr.');
    }

    if (!sandboxes.warm(target.id)) {
      const up = sandboxes.ready(target.id).then(() => true);

      // A person sees "Starting your app…" rather than an empty page while the sandbox wakes.
      if (wantsPage(req) && !(await Promise.race([up, after(PAGE_WAIT_MS, false)]))) {
        up.catch(() => undefined);

        return sendPage(req, res, 503, 'starting');
      }

      await up;
    }

    const port = target.port ?? (await firstPort(target.id));
    const notRunning = sandboxes.justStarted(target.id) ? 'starting' : undefined;

    if (!port) {
      return refuse(req, res, 503, 'no_port', 'The app is not running yet.', notRunning);
    }

    const headers = cleanHeaders(req.headers);
    const cookies = appCookies(req, cookieName(req));

    if (cookies) {
      headers.cookie = cookies;
    } else {
      delete headers.cookie;
    }

    if (headers.origin) {
      headers.origin = appOrigin(req, port);
    }

    Object.assign(headers, appHost(req, port));

    return forward(req, res, {
      host: await sandboxes.host(target.id),
      port,
      path: req.url,
      headers,
      onAnswer: (answer) => {
        sandboxes.touch(target.id);

        // An app's live feed may sit in a forgotten tab; what it carries counts, not its being open.
        const passive = isEventStream(answer);
        res.on('close', sandboxes.hold(target.id, { passive }));

        if (passive) {
          answer.on('data', (chunk) => chunk.length > KEEPALIVE_BYTES && sandboxes.touch(target.id));
        }
      },
      onFailure: () => {
        sandboxes.doubt(target.id);
        refuse(req, res, 502, 'unreachable', 'The sandbox did not answer.', notRunning);
      },
    });
  }

  /** An error for a preview: a page for a person, JSON for the app's own requests. */
  function refuse(req, res, status, code, message, page = code) {
    return wantsPage(req) ? sendPage(req, res, status, page) : sendJson(res, status, { error: message, code });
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
      const started = await sandboxes.ensure(id, await readJson(req));
      sandboxes.touch(id);

      return sendJson(res, 200, started);
    }

    // The Studio, while someone looks at the project: keeps it running, never starts it.
    if (rest === '/touch' && req.method === 'POST') {
      const awake = await sandboxes.awake(id);

      if (awake) {
        sandboxes.touch(id);
      }

      return sendJson(res, 200, { id, status: awake ? 'running' : 'stopped' });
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
      const needsRunning = NEEDS_RUNNING.test(rest) && !(rest === '/agent/exec' && req.method === 'POST');

      if (!needsRunning) {
        await sandboxes.ready(id);
      } else if (!(await sandboxes.awake(id))) {
        throw new RunnerError(409, 'stopped', 'The sandbox is paused.');
      }

      // `passive`: the Studio says this stream may be left open in a hidden tab (it sends /touch
      // while the tab is visible). Without it, an open stream means someone is there.
      const passive = url.searchParams.get('passive') === '1';

      if (!passive) {
        sandboxes.touch(id);
      }

      return forward(req, res, {
        onAnswer: (answer) => {
          res.on('close', sandboxes.hold(id, { passive }));

          if (passive) {
            // The agent's own pings start with a colon; anything else is something happening.
            answer.on('data', (chunk) => chunk[0] !== 0x3a && sandboxes.touch(id));
          }
        },
        onFailure: () => {
          sandboxes.doubt(id);
          sendJson(res, 502, { error: 'The sandbox did not answer.', code: 'unreachable' });
        },
        host: await sandboxes.host(id),
        port: agentPort,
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
    const target = parsePreviewHost(req.headers.host, previewDomain);

    const fail = (status, code, message) =>
      target ? refuse(req, res, status, code, message) : sendJson(res, status, { error: message, code });

    try {
      const url = new URL(req.url ?? '/', 'http://runner');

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
        return fail(error.status, error.code, error.message);
      }

      console.error('[sandbox-runner]', error?.message ?? error);

      return fail(500, 'internal', 'The sandbox runner could not do that.');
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

      // The person may have left while a paused sandbox wakes.
      let gone = false;
      socket.on('close', () => (gone = true));
      socket.on('error', () => socket.destroy());

      await sandboxes.ready(target.id);

      const port = target.port ?? (await firstPort(target.id));

      if (gone) {
        return undefined;
      }

      if (!port) {
        return refuse(503);
      }

      sandboxes.touch(target.id);

      // Kept open by a forgotten tab, a socket alone is not use; what passes through it is.
      const release = sandboxes.hold(target.id, { passive: true });
      const used = (chunk) => chunk.length > KEEPALIVE_BYTES && sandboxes.touch(target.id);
      socket.on('close', release);

      const upstream = net.connect(port, await sandboxes.host(target.id), () => {
        const lines = [`${req.method} ${req.url} HTTP/1.1`];

        const cookies = appCookies(req, cookieName(req));
        const origin = appOrigin(req, port);
        const replaced = {
          ...appHost(req, port),
          ...(cookies ? { cookie: cookies } : {}),
          ...(origin ? { origin } : {}),
        };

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
        upstream.on('data', used);
        socket.on('data', used);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });

      upstream.on('error', () => {
        sandboxes.doubt(target.id);
        socket.destroy();
      });
      socket.on('close', () => upstream.destroy());
    } catch (error) {
      refuse(error instanceof RunnerError ? error.status : 500);
    }

    return undefined;
  });

  return server;
}
