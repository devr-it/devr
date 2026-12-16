/*
 * URL rules for servers, in-app navigation and deep links. Pure functions (no Electron) so they are unit-tested.
 */

export type ServerUrlResult =
  | {
      ok: true;
      /** Normalized URL: origin plus optional base path, no trailing slash, no query or hash. */
      url: string;
      origin: string;
      /** True for http:// on a local or private network address. The UI shows a plain warning. */
      insecure: boolean;
    }
  | { ok: false; error: string };

export const INSECURE_WARNING =
  'This connection is not encrypted. Only use it on a network you trust, such as your own computer or office.';

/**
 * Sign-in providers the Studio may redirect to. Navigations to these stay inside the app so a sign-in flow can
 * finish and come back to the server. Anything else opens in the default browser.
 */
export const SIGN_IN_HOSTS: readonly string[] = [
  'accounts.google.com',
  'login.microsoftonline.com',
  'github.com',
  'gitlab.com',
  'appleid.apple.com',
];

/** True for loopback, private LAN (RFC 1918) and .local / .localhost hostnames. */
export function isLocalOrPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');

  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return true;
  }

  if (host === '::1') {
    return true;
  }

  const ipv4 = parseIPv4(host);

  if (!ipv4) {
    return false;
  }

  const [a, b] = ipv4;

  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function parseIPv4(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);

  if (!m) {
    return null;
  }

  const parts = m.slice(1).map(Number);

  return parts.every((n) => n >= 0 && n <= 255) ? parts : null;
}

/**
 * Validates a Devr server address typed by a person or received from a deep link.
 * Any https URL is fine. http is only allowed on this computer or a private network.
 */
export function validateServerUrl(input: string): ServerUrlResult {
  const raw = (input ?? '').trim();

  if (!raw) {
    return { ok: false, error: 'Enter the address of your Devr server.' };
  }

  if (raw.length > 2048) {
    return { ok: false, error: 'That address is too long.' };
  }

  // "localhost:5173" is a host and port, not a scheme.
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[^/:]+:\d+(?:[/?#]|$)/.test(raw);
  let candidate = raw;

  if (!hasScheme) {
    // "localhost:5173" or "192.168.1.20:8080" style input: default to http for local hosts, https otherwise.
    const hostPart = raw.split(/[/:?#]/)[0] ?? '';
    candidate = `${isLocalOrPrivateHost(hostPart) ? 'http' : 'https'}://${raw}`;
  }

  let url: URL;

  try {
    url = new URL(candidate);
  } catch {
    return { ok: false, error: 'That does not look like a web address.' };
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, error: 'Use an address that starts with https://' };
  }

  if (!url.hostname) {
    return { ok: false, error: 'That address has no server name.' };
  }

  if (url.username || url.password) {
    return { ok: false, error: 'Leave the user name and password out of the address.' };
  }

  const insecure = url.protocol === 'http:';

  if (insecure && !isLocalOrPrivateHost(url.hostname)) {
    return {
      ok: false,
      error: 'Use https:// for servers on the internet. http:// only works for this computer or your local network.',
    };
  }

  const basePath = url.pathname.replace(/\/+$/, '');

  return { ok: true, url: `${url.origin}${basePath}`, origin: url.origin, insecure };
}

function safeParse(input: string): URL | null {
  try {
    return new URL(input);
  } catch {
    return null;
  }
}

export function originOf(input: string): string | null {
  const url = safeParse(input);
  return url && (url.protocol === 'https:' || url.protocol === 'http:') ? url.origin : null;
}

export function isSameOrigin(target: string, serverUrl: string): boolean {
  const a = originOf(target);
  return a !== null && a === originOf(serverUrl);
}

/** Whether the Studio window may navigate to `target` itself. Everything else goes to the default browser. */
export function isAllowedInAppNavigation(target: string, serverUrl: string): boolean {
  if (isSameOrigin(target, serverUrl)) {
    return true;
  }

  const url = safeParse(target);

  if (!url || url.protocol !== 'https:') {
    return false;
  }

  const host = url.hostname.toLowerCase();

  return SIGN_IN_HOSTS.some((h) => host === h);
}

/** Only web and mail links are handed to the operating system. */
export function isSafeExternalUrl(target: string): boolean {
  const url = safeParse(target);
  return !!url && ['https:', 'http:', 'mailto:'].includes(url.protocol);
}

/** Resolves a Studio path ("/apps/123?tab=x") against the server. Returns null if it would leave the server. */
export function resolveStudioPath(serverUrl: string, path: string): string | null {
  const clean = (path ?? '').trim();

  if (clean.startsWith('//') || clean.startsWith('\\') || /^[a-z][a-z0-9+.-]*:/i.test(clean)) {
    return null;
  }

  const base = serverUrl.replace(/\/+$/, '');
  const relative = clean.startsWith('/') ? clean : `/${clean}`;
  const resolved = safeParse(`${base}${relative}`);

  if (!resolved || !isSameOrigin(resolved.href, serverUrl)) {
    return null;
  }

  return resolved.href;
}

export type DeepLink =
  | { kind: 'open'; path: string }
  /** Never acted on silently: the app asks the person to confirm the server first. */
  | { kind: 'connect'; url: string; insecure: boolean };

/**
 * Parses devr:// links:
 *   devr://open/apps/123        opens /apps/123 in the Studio
 *   devr://apps/123             same, short form
 *   devr://connect?url=https://devr.example.com   asks to connect to that server
 */
export function parseDeepLink(raw: string, scheme = 'devr'): DeepLink | null {
  const url = safeParse((raw ?? '').trim());

  if (!url || url.protocol !== `${scheme}:`) {
    return null;
  }

  const host = url.hostname.toLowerCase();

  if (host === 'connect') {
    const target = url.searchParams.get('url');

    if (!target) {
      return null;
    }

    const result = validateServerUrl(target);

    return result.ok ? { kind: 'connect', url: result.url, insecure: result.insecure } : null;
  }

  const pathname = decodeURIComponentSafe(url.pathname);

  if (pathname === null) {
    return null;
  }

  const rest = `${pathname}${url.search}${url.hash}`;
  let path: string;

  if (host === 'open' || host === '') {
    path = rest || '/';
  } else {
    path = `/${host}${rest}`;
  }

  if (!path.startsWith('/')) {
    path = `/${path}`;
  }

  // Collapse leading slashes so the path can never become protocol-relative ("//evil.example").
  path = path.replace(/^\/{2,}/, '/');

  if (path.includes('\\')) {
    return null;
  }

  return { kind: 'open', path };
}

function decodeURIComponentSafe(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** Finds a devr:// link in a command line (Windows and Linux deliver deep links as argv). */
export function findDeepLinkArg(argv: readonly string[], scheme = 'devr'): string | null {
  return argv.find((arg) => arg.toLowerCase().startsWith(`${scheme}://`)) ?? null;
}

/**
 * Reads the answer from <server>/api/health. A Devr server answers {"status":"healthy"}; newer servers also
 * send {"product":"devr"}, and when a product is named it must be Devr.
 */
export function interpretHealth(
  httpStatus: number,
  body: unknown,
): { ok: true; message: string } | { ok: false; message: string } {
  if (httpStatus === 404) {
    return { ok: false, message: 'This server answered, but it is not a Devr server.' };
  }

  if (httpStatus < 200 || httpStatus >= 300) {
    return { ok: false, message: `The server answered with an error (${httpStatus}). Try again in a moment.` };
  }

  if (!body || typeof body !== 'object') {
    return { ok: false, message: 'This server answered, but it is not a Devr server.' };
  }

  const data = body as Record<string, unknown>;
  const product = typeof data.product === 'string' ? data.product.toLowerCase() : undefined;

  if (product !== undefined && product !== 'devr') {
    return { ok: false, message: 'This server answered, but it is not a Devr server.' };
  }

  if (data.status !== 'healthy') {
    return { ok: false, message: 'This Devr server is not ready yet. Try again in a moment.' };
  }

  return { ok: true, message: 'Devr is running here.' };
}
