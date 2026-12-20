/*
 * Where a published app lives: the one place that builds and reads the
 * addresses of published apps. The app host (host.mjs), the Studio
 * (app/lib/team/app-address.ts re-exports this file), and the worker (through
 * app/lib/.server/connections/app-key.ts) all use it, so a link the Studio shows,
 * the address the app host answers on and the sign-in return check can't drift.
 *
 * Two ways to serve apps:
 *
 *   Own address (APP_HOST_DOMAIN set, e.g. apps.example.com). Every app gets its
 *   own origin, so browsers keep apps apart (cookies, storage, service workers):
 *     prod: https://<slug>.apps.example.com/
 *     dev:  https://<slug>--dev.apps.example.com/
 *   Single DNS labels, so one wildcard certificate (*.apps.example.com) covers
 *   both. The bare domain answers a small landing page, the health check, the
 *   server API for connections, and 301s old path addresses to the new ones.
 *
 *   Shared origin (APP_HOST_DOMAIN unset): every app under one address,
 *     prod: <APP_HOST_URL>/<slug>/
 *     dev:  <APP_HOST_URL>/_dev/<slug>/
 *   Cookie paths keep sessions apart, but a path is not a browser security
 *   boundary: any app's script can call another app's backend as its visitor.
 *   Only for apps you trust (self-hosting without wildcard DNS).
 *
 * Plain JavaScript (no build step, no dependencies) so the app host's own
 * Docker image can ship it as is; types are in app-address.d.mts.
 */

export const DEV_PREFIX = '_dev';
export const DEV_SUFFIX = '--dev';

const SLUG = /^[a-z0-9][a-z0-9-]{0,59}$/;

/** A slug the app host can serve, in both modes (also a valid DNS label with or without "--dev"). */
export function isAppSlug(slug) {
  return typeof slug === 'string' && SLUG.test(slug) && !slug.endsWith('-') && !slug.endsWith(DEV_SUFFIX);
}

/** "https://*.Apps.Example.com:443/" → "apps.example.com"; '' when not a usable domain. */
export function normalizeDomain(value) {
  let domain = typeof value === 'string' ? value.trim().toLowerCase() : '';

  domain = domain
    .replace(/^[a-z]+:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .replace(/^\*\./, '')
    .replace(/\.+$/, '');

  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain) || domain === 'localhost'
    ? domain
    : '';
}

function trimBase(value) {
  const raw = typeof value === 'string' ? value.trim() : '';

  if (!raw) {
    return '';
  }

  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    return `${url.protocol}//${url.host}${url.pathname}`.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/**
 * Reads the two settings from an environment (process.env, the Studio's env).
 *   base:   APP_HOST_URL without a trailing slash (in own-address mode it
 *           defaults to https://<domain>); '' when apps have no address yet.
 *   domain: APP_HOST_DOMAIN, '' in shared-origin mode.
 */
export function appAddressConfig(env = {}) {
  const domain = normalizeDomain(env.APP_HOST_DOMAIN);
  const base = trimBase(env.APP_HOST_URL) || (domain ? `https://${domain}` : '');

  return { base, domain };
}

/** 'own' (every app its own origin) or 'shared' (one origin, paths). */
export function addressMode(config) {
  return config?.domain ? 'own' : 'shared';
}

/** Scheme and port of app addresses: those of APP_HOST_URL when it is the bare domain, otherwise https. */
function schemeOf(config) {
  try {
    const url = new URL(config.base);

    if (url.hostname === config.domain) {
      return { protocol: url.protocol, port: url.port };
    }
  } catch {
    // fall through
  }

  return { protocol: 'https:', port: '' };
}

/** "<slug>" for prod, "<slug>--dev" for dev: the app's DNS label. */
export function appLabel(slug, env) {
  return env === 'dev' ? `${slug}${DEV_SUFFIX}` : slug;
}

/** The other way round; null when the label does not name an app. */
export function parseAppLabel(label) {
  const value = String(label || '').toLowerCase();
  const dev = value.endsWith(DEV_SUFFIX);
  const slug = dev ? value.slice(0, -DEV_SUFFIX.length) : value;

  return isAppSlug(slug) ? { slug, env: dev ? 'dev' : 'prod' } : null;
}

/** The app's own origin (own-address mode only), e.g. https://orders--dev.apps.example.com */
export function appOrigin(config, slug, env) {
  if (!config?.domain || !isAppSlug(slug)) {
    return null;
  }

  const { protocol, port } = schemeOf(config);

  return `${protocol}//${appLabel(slug, env)}.${config.domain}${port ? `:${port}` : ''}`;
}

/** The public address of an app on an environment, ending in "/"; null when there is none. */
export function appUrl(config, slug, env) {
  if (!isAppSlug(slug)) {
    return null;
  }

  if (config?.domain) {
    return `${appOrigin(config, slug, env)}/`;
  }

  if (!config?.base) {
    return null;
  }

  return `${config.base}${mountPath(env, slug)}`;
}

/** Something under an app's address: appEndpoint('https://a.apps.x/', '_api/auth/invite') */
export function appEndpoint(appAddress, path) {
  const base = appAddress.endsWith('/') ? appAddress : `${appAddress}/`;
  return `${base}${String(path).replace(/^\/+/, '')}`;
}

/** The app's built-in backend: <app address>_api/ */
export function appApiUrl(config, slug, env) {
  const url = appUrl(config, slug, env);
  return url ? appEndpoint(url, '_api/') : null;
}

/** Where apps with their own server call connections (with their app key): always the bare app host. */
export function connectionsServerUrl(config) {
  return config?.base ? `${config.base}/_connections/` : null;
}

/** The path an app is mounted at on the shared origin; "/" when it has its own origin. */
export function mountPath(env, slug, mode = 'shared') {
  if (mode === 'own') {
    return '/';
  }

  return env === 'dev' ? `/${DEV_PREFIX}/${slug}/` : `/${slug}/`;
}

/**
 * A request path inside an app's own origin → the file it names.
 *   "/" → "index.html", "/docs/" → "docs/index.html"; null for traversal or bad encoding.
 */
export function parseFilePath(pathname) {
  let decoded;

  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  const parts = decoded.split('/').slice(1);

  if (parts.some((part) => part === '..' || part === '.')) {
    return null;
  }

  let filePath = parts.join('/');

  if (filePath === '' || filePath.endsWith('/')) {
    filePath += 'index.html';
  }

  return filePath;
}

/**
 * A shared-origin request path → { env, slug, filePath, needsSlash }.
 *   /orders/            → prod, "orders", "index.html"
 *   /_dev/orders/a.js   → dev,  "orders", "a.js"
 *   /orders             → needsSlash (redirect so relative URLs resolve)
 * Returns null for paths that do not name an app.
 */
export function parseAppPath(pathname) {
  let decoded;

  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  const parts = decoded.split('/').slice(1);
  let env = 'prod';

  if (parts[0] === DEV_PREFIX) {
    env = 'dev';
    parts.shift();
  }

  const slug = parts.shift();

  if (!slug || !SLUG.test(slug)) {
    return null;
  }

  if (parts.length === 0) {
    return { env, slug, filePath: 'index.html', needsSlash: true };
  }

  const filePath = parseFilePath(`/${parts.join('/')}`);

  return filePath === null ? null : { env, slug, filePath, needsSlash: false };
}

function hostnameOf(host) {
  return String(host || '')
    .split(',')[0]
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, '')
    .replace(/\.$/, '');
}

/**
 * What a Host header names in own-address mode:
 *   { kind: 'app', slug, env }  <slug>.<domain> or <slug>--dev.<domain>
 *   { kind: 'root' }            the bare domain, or APP_HOST_URL's host
 *   { kind: 'unknown' }         anything else (rejected)
 */
export function hostTarget(config, host) {
  const name = hostnameOf(host);

  if (!config?.domain || !name) {
    return { kind: 'unknown' };
  }

  let baseHost = '';

  try {
    baseHost = new URL(config.base).hostname;
  } catch {
    // no base
  }

  if (name === config.domain || name === baseHost) {
    return { kind: 'root' };
  }

  if (!name.endsWith(`.${config.domain}`)) {
    return { kind: 'unknown' };
  }

  const label = name.slice(0, -config.domain.length - 1);
  const app = label.includes('.') ? null : parseAppLabel(label);

  return app ? { kind: 'app', ...app } : { kind: 'unknown' };
}

/**
 * Reads an address back: { slug, env } when `url` is a page of a published app
 * (on its own origin, or under its path on the shared origin), else null.
 */
export function appFromUrl(config, url) {
  let target;

  try {
    target = new URL(url);
  } catch {
    return null;
  }

  if (config?.domain) {
    const { protocol, port } = schemeOf(config);

    if (target.protocol !== protocol || target.port !== port) {
      return null;
    }

    const where = hostTarget(config, target.hostname);

    return where.kind === 'app' ? { slug: where.slug, env: where.env } : null;
  }

  let base;

  try {
    base = new URL(config?.base ?? '');
  } catch {
    return null;
  }

  const basePath = base.pathname.replace(/\/+$/, '');

  if (target.origin !== base.origin || !target.pathname.startsWith(`${basePath}/`)) {
    return null;
  }

  const parsed = parseAppPath(target.pathname.slice(basePath.length));

  return parsed ? { slug: parsed.slug, env: parsed.env } : null;
}

/**
 * Old shared-origin address → the app's own address (own-address mode), keeping
 * the rest of the path and the query: /_dev/orders/list?x=1 → https://orders--dev.<domain>/list?x=1
 * null when the path does not name an app.
 */
export function ownAddressFor(config, pathname, search = '') {
  const parsed = parseAppPath(pathname);

  if (!parsed || !config?.domain || !isAppSlug(parsed.slug)) {
    return null;
  }

  const parts = pathname.split('/').slice(1);

  if (parts[0] === DEV_PREFIX) {
    parts.shift();
  }

  parts.shift();

  return `${appOrigin(config, parsed.slug, parsed.env)}/${parts.join('/')}${search}`;
}
