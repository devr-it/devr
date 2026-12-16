import { addressMode, hostTarget, mountPath, ownAddressFor, parseAppPath, parseFilePath } from './app-address.mjs';
import { clientIp, createBackend } from './backend.mjs';
import { createConnections } from './connections.mjs';
import { createConnectors } from './connectors.mjs';
import { appFromReferer, cacheControlFor, injectIntoHtml, isSpaRoute, pageSecurityHeaders } from './lib.mjs';
import { orgOfApp, singleTenancy } from './tenancy.mjs';

/*
 * Request handling for the app host, apart from server.mjs so tests can drive
 * it against a real database. See server.mjs for what the host serves.
 *
 * Two modes (app-address.mjs):
 *
 *   Own address (addresses.domain set): routing by Host header. Each app is its
 *   own origin, <slug>.<domain> and <slug>--dev.<domain>, so the browser keeps
 *   apps apart: host-only __Host- session cookies, storage, service workers.
 *   The bare domain answers a landing page, /healthz, the server API for
 *   connections and 301s old path addresses; any other host is refused.
 *
 *   Shared origin (no domain): every app under one origin by path. Isolation
 *   rests on per-app cookie paths (backend.mjs), the strict page headers below,
 *   uploads that never render as pages (files.mjs), every backend query scoped
 *   to the app and environment the URL names, and no service worker outside an
 *   app's own path. That keeps honest apps apart but is not a browser security
 *   boundary: only for trusted apps. See TEAM_MODE.md, "Give each app its own address".
 */

/*
 * Organizations (tenancy.mjs): every app belongs to one organization, and the
 * database shows a connection only its organization's rows. Each request first
 * finds the app's organization on the system path (by slug, or by app id for an
 * app's own server) and then does all of its work inside that organization.
 * Nothing runs outside an app's scope except that lookup, so a request can
 * never read another organization's apps, records, files, users or sessions.
 */

/**
 * @param sql postgres client (used as it is when options.tenancy is not given: one organization, tests)
 * @param options.masterKey TEAM_SECRET_KEY (connectors, file links)
 * @param options.previousKey TEAM_SECRET_KEY_PREVIOUS, read while secrets are being rotated
 * @param options.fileQuotaBytes file storage per app
 * @param options.studioOrigin Devr's origin, the only other site allowed to frame an app
 * @param options.addresses appAddressConfig(...) from app-address.mjs: { base, domain }; shared origin when no domain
 * @param options.tenancy createTenancy(...) from tenancy.mjs: per-organization connections
 */
export function createHost(
  sql,
  {
    masterKey = '',
    previousKey = '',
    fileQuotaBytes,
    studioOrigin = '',
    addresses = { base: '', domain: '' },
    env = process.env,
    transport,
    tenancy = singleTenancy(sql),
  } = {},
) {
  const STUDIO_ORIGIN = studioOrigin;
  const MODE = addressMode(addresses);

  // From here on `sql` is the current organization's connection (none outside an app's scope).
  const db = tenancy.sql;

  const orgCache = new Map(); // slug or "id:<appId>" -> { value, expires }

  async function cachedOrg(key, lookup) {
    const hit = orgCache.get(key);

    if (hit && hit.expires > Date.now()) {
      return hit.value;
    }

    const value = await orgOfApp(tenancy.system, lookup);

    // Unknown apps are not cached, so a fresh publish shows up immediately.
    if (value) {
      if (orgCache.size > 5000) {
        orgCache.clear();
      }

      orgCache.set(key, { value, expires: Date.now() + 3000 });
    }

    return value;
  }

  /** fn inside the organization that owns the app at this slug (none when there is no such app). */
  async function inApp(slug, fn) {
    return tenancy.run(await cachedOrg(slug, { slug }), fn);
  }

  /** The same for an app known by id (an app's own server, with its app key). */
  async function inAppById(appId, fn) {
    return tenancy.run(await cachedOrg(`id:${appId}`, { appId }), fn);
  }

  return createHandler(db, {
    STUDIO_ORIGIN,
    MODE,
    addresses,
    masterKey,
    previousKey,
    fileQuotaBytes,
    env,
    transport,
    inApp,
    inAppById,
    scopeKey: tenancy.currentOrgId,
  });
}

function createHandler(
  sql,
  {
    STUDIO_ORIGIN,
    MODE,
    addresses,
    masterKey,
    previousKey,
    fileQuotaBytes,
    env,
    transport,
    inApp,
    inAppById,
    scopeKey,
  },
) {
  const handleApi = createBackend(sql, { masterKey, fileQuotaBytes });

  const handleConnect = createConnectors(sql, {
    masterKey,
    previousKey,
    currentUser: handleApi.currentUser,
    clientIp,
  });
  const connections = createConnections(sql, {
    masterKey,
    previousKey,
    currentUser: handleApi.currentUser,
    loadConfig: handleApi.loadConfig,
    clientIp,
    env,
    inAppScope: inAppById,
    scopeKey,
    ...(transport ? { transport } : {}),
  });

  /* ---------- small caches ---------- */

  const appCache = new Map(); // "env:slug" -> { value, expires }

  /** The app (and the release on this env, if any) for API calls. */
  async function appForApi(env, slug) {
    const key = `${env}:${slug}`;
    const hit = appCache.get(key);

    if (hit && hit.expires > Date.now()) {
      return hit.value;
    }

    const rows = await sql`
      select a.id, e.release_id from studio_apps a
      left join studio_app_envs e on e.app_id = a.id and e.env = ${env}
      where a.slug = ${slug}`.catch((error) => {
      if (error?.code === '42P01') {
        return [];
      }

      throw error;
    });

    const value = rows[0] ? { appId: rows[0].id, releaseId: rows[0].release_id } : null;

    if (value) {
      appCache.set(key, { value, expires: Date.now() + 3000 });
    }

    return value;
  }

  const releaseCache = new Map(); // "env:slug" -> { value, expires }
  const RELEASE_TTL_MS = 3000;

  async function currentRelease(env, slug) {
    const key = `${env}:${slug}`;
    const hit = releaseCache.get(key);

    if (hit && hit.expires > Date.now()) {
      return hit.value;
    }

    // Studio creates the tables on first use; until then nothing is published.
    const rows = await sql`
      select e.release_id, r.number
      from studio_apps a
      join studio_app_envs e on e.app_id = a.id and e.env = ${env}
      join studio_app_releases r on r.id = e.release_id
      where a.slug = ${slug}`.catch((error) => {
      if (error?.code === '42P01') {
        return [];
      }

      throw error;
    });

    const [row] = rows;
    const value = row ? { id: row.release_id, number: row.number } : null;

    // Misses are not cached, so a fresh publish or promote shows up immediately.
    if (value) {
      releaseCache.set(key, { value, expires: Date.now() + RELEASE_TTL_MS });
    }

    return value;
  }

  /*
   * "Made with Devr": on unless a workspace admin turned it off, with a
   * Remix link when the app's owner allows remixes. Databases from before
   * these settings existed simply get the default.
   */
  const badgeCache = new Map(); // slug -> { value, expires }
  const BADGE_TTL_MS = 30_000;

  async function badgeFor(slug) {
    const hit = badgeCache.get(slug);

    if (hit && hit.expires > Date.now()) {
      return hit.value;
    }

    let value = { show: true, remixable: false };

    try {
      const [prefs] = await sql`select made_with_badge from workspace_prefs where id = 1`;
      value.show = prefs ? prefs.made_with_badge !== false : true;
    } catch (error) {
      if (error?.code !== '42P01') {
        throw error;
      }
    }

    if (value.show) {
      try {
        const [app] = await sql`select remixable from studio_apps where slug = ${slug}`;
        value = { ...value, remixable: app?.remixable === true };
      } catch (error) {
        if (error?.code !== '42703' && error?.code !== '42P01') {
          throw error;
        }
      }
    }

    badgeCache.set(slug, { value, expires: Date.now() + BADGE_TTL_MS });

    return value;
  }

  const fileCache = new Map(); // "release:path" -> { type, body } (LRU by insertion)
  const FILE_CACHE_LIMIT = 96 * 1024 * 1024;

  let fileCacheBytes = 0;

  async function readFile(releaseId, filePath) {
    const key = `${releaseId}:${filePath}`;
    const hit = fileCache.get(key);

    if (hit) {
      fileCache.delete(key);
      fileCache.set(key, hit);

      return hit;
    }

    const [row] = await sql`
      select content_type, content from studio_app_files where release_id = ${releaseId} and path = ${filePath}`;

    if (!row) {
      return null;
    }

    const value = { type: row.content_type, body: row.content };

    if (value.body.length < 8 * 1024 * 1024) {
      fileCache.set(key, value);
      fileCacheBytes += value.body.length;

      for (const [oldKey, old] of fileCache) {
        if (fileCacheBytes <= FILE_CACHE_LIMIT) {
          break;
        }

        fileCache.delete(oldKey);
        fileCacheBytes -= old.body.length;
      }
    }

    return value;
  }

  /* ---------- responses ---------- */

  const BASE_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  };

  function send(res, status, body, headers = {}) {
    res.writeHead(status, { ...BASE_HEADERS, ...headers });
    res.end(body);
  }

  const MARK =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="44" height="44"><defs><linearGradient id="c" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3A3A3C"/><stop offset="1" stop-color="#0B0B0D"/></linearGradient></defs><rect width="64" height="64" rx="15" fill="url(#c)"/><g fill="#fff"><path fill-rule="evenodd" d="M32 22.5a14.5 14.5 0 1 0 0 29a14.5 14.5 0 1 0 0-29Zm0 7a7.5 7.5 0 1 1 0 15a7.5 7.5 0 1 1 0-15Z"/><rect x="39.5" y="12" width="7" height="39.5" rx="3.5"/><circle cx="19.5" cy="17.5" r="3.5" fill-opacity=".5"/></g></svg>';

  function page(title, message) {
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title><style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text",Inter,"Segoe UI",sans-serif;background:#f7f4f1;color:#16171d}
  @media (prefers-color-scheme:dark){body{background:#0b0b0d;color:#f5f5f7}.c{background:#1c1c1e!important}}
  .c{background:#fff;border-radius:20px;padding:32px 36px;box-shadow:0 20px 48px rgba(0,0,0,.08);max-width:420px;text-align:center}
  h1{font-size:22px;letter-spacing:-.02em;margin:0 0 6px}p{margin:0;color:#8e8e93}</style></head>
  <body><div class="c"><div style="margin-bottom:14px">${MARK}</div><h1>${title}</h1><p>${message}</p></div></body></html>`;
  }

  function serveApp(req, res, target) {
    return inApp(target.slug, () => serveAppInScope(req, res, target));
  }

  async function serveAppInScope(req, res, { env, slug, filePath, mount = mountPath(env, slug) }) {
    const release = await currentRelease(env, slug);

    if (!release) {
      return send(
        res,
        404,
        page(
          'Not published yet',
          env === 'dev' ? 'This app has no Dev release.' : 'This app has not been promoted to Prod yet.',
        ),
        { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      );
    }

    let file = await readFile(release.id, filePath);
    let servedPath = filePath;

    if (!file && isSpaRoute(filePath, req.headers.accept)) {
      file = await readFile(release.id, 'index.html');
      servedPath = 'index.html';
    }

    if (!file) {
      return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    }

    const etag = `"${release.id}:${servedPath}"`;

    const headers = {
      'Content-Type': file.type,
      'Cache-Control': cacheControlFor(servedPath, file.type),
      ETag: etag,
    };

    if (file.type.startsWith('text/html')) {
      const badge = await badgeFor(slug);

      const html = injectIntoHtml(file.body.toString('utf-8'), {
        env,
        slug,
        releaseNumber: release.number,
        base: mount,
        madeWith: badge.show ? { studioOrigin: STUDIO_ORIGIN, remixable: badge.remixable } : null,
      });

      // Only Devr itself (live thumbnails, previews) may frame an app; not other apps on this host.
      Object.assign(headers, pageSecurityHeaders(STUDIO_ORIGIN));

      if (env === 'dev') {
        headers['X-Robots-Tag'] = 'noindex';
      }

      return send(res, 200, req.method === 'HEAD' ? undefined : html, headers);
    }

    if (req.headers['if-none-match'] === etag) {
      return send(res, 304, undefined, headers);
    }

    return send(res, 200, req.method === 'HEAD' ? undefined : file.body, headers);
  }

  const JSON_404 = JSON.stringify({ error: 'Unknown app.', code: 'unknown_app' });

  /** The built-in backend, connectors and connections of one app; false when the path is none of them. */
  async function handleAppApi(req, res, target, url) {
    const { filePath } = target;
    const kind = ['_api/', '_connect/', '_connections/'].find((prefix) => filePath.startsWith(prefix));

    if (!kind) {
      return false;
    }

    return inApp(target.slug, () => handleAppApiInScope(req, res, target, url, kind));
  }

  async function handleAppApiInScope(req, res, target, url, kind) {
    const { filePath } = target;
    const app = await appForApi(target.env, target.slug);

    if (!app) {
      res.writeHead(404, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON_404);

      return true;
    }

    const ctx = { ...app, env: target.env, mount: target.mount, ownOrigin: MODE === 'own' };
    const rawRest = (prefix) => url.pathname.slice(url.pathname.indexOf(`/${prefix}`) + prefix.length + 1);

    if (kind === '_api/') {
      // Built-in backend: <mount>_api/...
      await handleApi(req, res, ctx, filePath.slice('_api/'.length), url.searchParams);
    } else if (kind === '_connect/') {
      // Connectors: <mount>_connect/<service>/... (from the raw path: a trailing "/" is not "index.html").
      await handleConnect(req, res, ctx, decodeURIComponent(rawRest('_connect/')), url.search);
    } else {
      // Connections to people's own tools: <mount>_connections/...
      await connections.handleApp(req, res, ctx, rawRest('_connections/'));
    }

    return true;
  }

  function landing(res, pathname) {
    return send(
      res,
      pathname === '/' ? 200 : 404,
      pathname === '/'
        ? page('Devr', 'Apps built and published with Devr live here.')
        : page('Not found', 'There is no app at this address.'),
      { 'Content-Type': 'text/html; charset=utf-8' },
    );
  }

  const NO_WORKER = {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  };

  /* ---------- own address: routing by Host ---------- */

  async function handleOwnAddress(req, res, url) {
    const where = hostTarget(addresses, req.headers.host);

    if (where.kind === 'unknown') {
      return send(res, 421, page('Unknown address', 'This address does not belong to a Devr app.'), {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
    }

    if (where.kind === 'root') {
      // The server API for apps with their own server (app key, never cookies).
      if (url.pathname === '/_connections' || url.pathname.startsWith('/_connections/')) {
        return await connections.handleServer(req, res, url.pathname.slice('/_connections/'.length));
      }

      // Never a service worker on the bare domain.
      if (req.headers['service-worker'] === 'script') {
        return send(res, 403, 'Service workers are only allowed inside an app.', NO_WORKER);
      }

      // Old shared-origin addresses move to the app's own address. Sessions do not move with them.
      const moved = ownAddressFor(addresses, url.pathname, url.search);

      if (moved) {
        return send(res, req.method === 'GET' || req.method === 'HEAD' ? 301 : 308, undefined, {
          Location: moved,
          'Cache-Control': 'public, max-age=3600',
        });
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
      }

      return landing(res, url.pathname);
    }

    const filePath = parseFilePath(url.pathname);

    if (filePath === null) {
      return send(res, 404, page('Not found', 'There is no page at this address.'), {
        'Content-Type': 'text/html; charset=utf-8',
      });
    }

    const target = { env: where.env, slug: where.slug, filePath, mount: '/' };

    if (await handleAppApi(req, res, target, url)) {
      return undefined;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
    }

    // The app has the whole origin, so its service worker can only ever control its own pages.
    if (req.headers['service-worker'] === 'script' && filePath.startsWith('_')) {
      return send(res, 403, 'Service workers are only allowed inside an app.', NO_WORKER);
    }

    return await serveApp(req, res, target);
  }

  /* ---------- shared origin: routing by path ---------- */

  async function handleSharedOrigin(req, res, url) {
    const apiTarget = parseAppPath(url.pathname);

    if (
      apiTarget &&
      !apiTarget.needsSlash &&
      (await handleAppApi(req, res, { ...apiTarget, mount: mountPath(apiTarget.env, apiTarget.slug) }, url))
    ) {
      return undefined;
    }

    // The same, from an app's own server (with its app key): /_connections/...
    if (url.pathname === '/_connections' || url.pathname.startsWith('/_connections/')) {
      return await connections.handleServer(req, res, url.pathname.slice('/_connections/'.length));
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
    }

    /*
     * A service worker controls every page under its script's folder. Only
     * scripts inside an app's own path may be one: a script served from the
     * host root (through the Referer fallback below) would control every app.
     */
    if (req.headers['service-worker'] === 'script') {
      const direct = parseAppPath(url.pathname);

      if (!direct || direct.needsSlash || direct.filePath.startsWith('_')) {
        return send(res, 403, 'Service workers are only allowed inside an app.', NO_WORKER);
      }
    }

    if (url.pathname === '/' || url.pathname === '/favicon.ico') {
      return landing(res, url.pathname);
    }

    const target = parseAppPath(url.pathname);

    if (target?.needsSlash) {
      return send(res, 301, undefined, { Location: `${mountPath(target.env, target.slug)}${url.search}` });
    }

    if (target && (await inApp(target.slug, () => currentRelease(target.env, target.slug)))) {
      return await serveApp(req, res, target);
    }

    // Absolute asset URLs ("/assets/x.js") from an app page: resolve through the Referer.
    const owner = appFromReferer(req.headers.referer, req.headers.host);

    if (owner) {
      const filePath = url.pathname.replace(/^\/+/, '') || 'index.html';
      return await serveApp(req, res, { ...owner, filePath });
    }

    if (target) {
      return await serveApp(req, res, target);
    }

    return send(res, 404, page('Not found', 'There is no app at this address.'), {
      'Content-Type': 'text/html; charset=utf-8',
    });
  }

  return async function handleRequest(req, res) {
    try {
      const url = new URL(req.url ?? '/', 'http://local');

      // Health checks come with any Host (platform probes, Docker, the Studio's internal address).
      if (url.pathname === '/healthz') {
        return send(res, 200, 'ok', { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      }

      return MODE === 'own' ? await handleOwnAddress(req, res, url) : await handleSharedOrigin(req, res, url);
    } catch (error) {
      console.error('Request failed', req.url, error);

      if (!res.headersSent) {
        send(res, 500, page('Something went wrong', 'Please try again in a moment.'), {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
      } else {
        res.end();
      }
    }
  };
}
