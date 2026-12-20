/*
 * Server-side requests to addresses a person typed (custom connectors, the git
 * proxy, a self-hosted GitLab, site import) must only ever reach the public
 * internet. This refuses loopback, private, link-local, carrier-grade NAT,
 * cloud metadata and internal host names, in two steps:
 *
 * 1. checkPublicUrl: the URL itself (scheme, credentials, host name, IP literals
 *    in every spelling: dotted, decimal, hex, octal, IPv4-mapped IPv6 ...).
 * 2. assertPublicUrl: step 1, then the host name is resolved where the runtime
 *    has DNS (Node; workerd with node:dns) and every address is checked again.
 *    Where DNS is not available only step 1 applies.
 *
 * guardedFetch wraps fetch with both steps and re-checks every redirect hop.
 * A DNS answer can still change between the check and the request (rebinding);
 * the network layer (egress firewall) is the final line, see TEAM_MODE.md.
 */

export class UnsafeUrlError extends Error {
  constructor(
    message: string,
    readonly reason: string,
  ) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

export type Resolver = (hostname: string) => Promise<string[]>;

export interface PublicUrlOptions {
  /** Allowed schemes. Default: https only. */
  protocols?: string[];

  /** Allowed ports (as strings); empty port (the scheme default) is always allowed. Default: any. */
  ports?: string[];
}

const BLOCKED_NAME =
  /(^|\.)(localhost|localdomain|local|internal|intranet|lan|home|corp|private|home\.arpa|in-addr\.arpa|ip6\.arpa|railway\.internal)$/i;

/** Well-known metadata host names (the IPs are covered by the ranges below). */
const METADATA_NAMES = new Set(['metadata', 'metadata.google.internal', 'metadata.goog', 'instance-data']);

/** Strict dotted-quad IPv4 → four octets, or null. */
export function parseIPv4(host: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);

  if (!match) {
    return null;
  }

  const octets = match.slice(1).map(Number);

  return octets.every((octet) => octet <= 255) ? octets : null;
}

/** Any other way to write an IPv4 address (2130706433, 0x7f.1, 017.0.0.1, 127.1). */
function looksLikeNumericHost(host: string): boolean {
  return /^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+)){0,3}$/i.test(host);
}

export function isPrivateIPv4([a, b]: number[]): boolean {
  return (
    a === 0 || // "this network"
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) || // IETF protocol assignments, 192.0.0.0/24 and 192.0.2.0/24
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast, reserved, broadcast
  );
}

/** IPv6 text → eight 16-bit groups, or null. Accepts "::", an embedded IPv4 tail and a zone id. */
export function parseIPv6(input: string): number[] | null {
  let host = input.replace(/^\[|\]$/g, '').toLowerCase();

  const zone = host.indexOf('%');

  if (zone >= 0) {
    host = host.slice(0, zone);
  }

  if (!host.includes(':') || !/^[0-9a-f:.]+$/.test(host)) {
    return null;
  }

  const lastColon = host.lastIndexOf(':');
  const last = host.slice(lastColon + 1);

  // "::ffff:127.0.0.1" → "::ffff:7f00:1"
  if (last.includes('.')) {
    const v4 = parseIPv4(last);

    if (!v4) {
      return null;
    }

    host = `${host.slice(0, lastColon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }

  const halves = host.split('::');

  if (halves.length > 2) {
    return null;
  }

  const toGroups = (part: string) => (part ? part.split(':') : []);
  const head = toGroups(halves[0]);
  const rest = halves.length === 2 ? toGroups(halves[1]) : [];

  if ([...head, ...rest].some((group) => !/^[0-9a-f]{1,4}$/.test(group))) {
    return null;
  }

  const fixed = head.length + rest.length;

  if (halves.length === 1 && fixed !== 8) {
    return null;
  }

  if (fixed > 8 || (halves.length === 2 && fixed === 8)) {
    return null;
  }

  const zeros = new Array(8 - fixed).fill(0);

  return [...head.map((g) => parseInt(g, 16)), ...zeros, ...rest.map((g) => parseInt(g, 16))];
}

export function isPrivateIPv6(groups: number[]): boolean {
  const [g0, g1, , , , g5, g6, g7] = groups;
  const embedded = () => [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff];

  if (groups.slice(0, 7).every((g) => g === 0) && (g7 === 0 || g7 === 1)) {
    return true; // :: and ::1
  }

  if (groups.slice(0, 5).every((g) => g === 0) && (g5 === 0xffff || g5 === 0)) {
    return isPrivateIPv4(embedded()) || groups.slice(0, 6).every((g) => g === 0); // ::ffff:a.b.c.d and ::a.b.c.d
  }

  if (g0 === 0x64 && g1 === 0xff9b) {
    return isPrivateIPv4(embedded()); // NAT64
  }

  if (g0 === 0x2002) {
    return isPrivateIPv4([g1 >> 8, g1 & 0xff, groups[2] >> 8, groups[2] & 0xff]); // 6to4
  }

  return (
    (g0 & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (g0 & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (g0 & 0xffc0) === 0xfec0 || // fec0::/10 site-local (deprecated)
    (g0 & 0xff00) === 0xff00 || // multicast
    (g0 === 0x2001 && g1 === 0x0db8) // documentation
  );
}

/** Whether an IP address (v4 or v6 text) is anything but a public unicast address. */
export function isPrivateAddress(address: string): boolean {
  const v4 = parseIPv4(address);

  if (v4) {
    return isPrivateIPv4(v4);
  }

  const v6 = parseIPv6(address);

  return v6 ? isPrivateIPv6(v6) : true;
}

/** Host names that are never public, whatever they resolve to. */
export function isBlockedHostname(raw: string): boolean {
  const host = raw.toLowerCase().replace(/\.$/, '');

  if (host.startsWith('[') || host.includes(':')) {
    return isPrivateAddress(host);
  }

  return (
    !host.includes('.') ||
    METADATA_NAMES.has(host) ||
    BLOCKED_NAME.test(host) ||
    (parseIPv4(host) ? isPrivateAddress(host) : looksLikeNumericHost(host))
  );
}

/** Step 1: checks the URL alone. Returns the parsed URL or throws UnsafeUrlError. */
export function checkPublicUrl(raw: string | URL, options: PublicUrlOptions = {}): URL {
  const protocols = options.protocols ?? ['https:'];

  let url: URL;

  try {
    url = new URL(String(raw));
  } catch {
    throw new UnsafeUrlError('That is not a valid web address.', 'invalid');
  }

  if (!protocols.includes(url.protocol)) {
    throw new UnsafeUrlError(
      `Use a web address that starts with ${protocols.map((p) => `${p}//`).join(' or ')}.`,
      'protocol',
    );
  }

  if (url.username || url.password) {
    throw new UnsafeUrlError('Put credentials in a header, not in the web address.', 'credentials');
  }

  if (options.ports && url.port && !options.ports.includes(url.port)) {
    throw new UnsafeUrlError('That port is not allowed.', 'port');
  }

  if (isBlockedHostname(url.hostname)) {
    throw new UnsafeUrlError('Only public internet addresses are allowed, not local or private ones.', 'private');
  }

  return url;
}

type DnsModule = { promises: { lookup(host: string, options: { all: true }): Promise<{ address: string }[]> } };

/** DNS through node:dns where the runtime has it (Node, workerd with nodejs_compat); null elsewhere. */
export const systemResolver: Resolver | null = (() => {
  const getBuiltin = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process
    ?.getBuiltinModule;

  if (typeof getBuiltin !== 'function') {
    return null;
  }

  let dns: DnsModule | undefined;

  try {
    dns = getBuiltin('node:dns') as DnsModule | undefined;
  } catch {
    return null;
  }

  if (!dns?.promises?.lookup) {
    return null;
  }

  return async (hostname: string) => (await dns.promises.lookup(hostname, { all: true })).map((r) => r.address);
})();

/** Step 1 and step 2: also refuses host names that resolve to a private address. */
export async function assertPublicUrl(
  raw: string | URL,
  options: PublicUrlOptions & { resolve?: Resolver | null } = {},
): Promise<URL> {
  const url = checkPublicUrl(raw, options);
  const resolve = options.resolve === undefined ? systemResolver : options.resolve;
  const host = url.hostname.replace(/^\[|\]$/g, '');

  if (!resolve || parseIPv4(host) || parseIPv6(host)) {
    return url;
  }

  let addresses: string[];

  try {
    addresses = await resolve(host);
  } catch (error) {
    const code = (error as { code?: string })?.code;

    // A name that does not exist fails at fetch time anyway; a runtime without DNS falls back to step 1.
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ENODATA') {
      throw new UnsafeUrlError(`${url.hostname} could not be found.`, 'dns');
    }

    return url;
  }

  if (addresses.some(isPrivateAddress)) {
    throw new UnsafeUrlError('Only public internet addresses are allowed, not local or private ones.', 'private');
  }

  return url;
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * fetch that only reaches public addresses. Redirects are followed by hand (up
 * to maxRedirects) so each hop is checked; a caller asking for redirect
 * "manual" or "error" gets that behaviour unchanged.
 */
export function guardedFetch(
  options: PublicUrlOptions & { resolve?: Resolver | null; fetch?: FetchLike; maxRedirects?: number } = {},
): FetchLike {
  const baseFetch: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const maxRedirects = options.maxRedirects ?? 5;

  return async (input, init = {}) => {
    const request = typeof input === 'string' || input instanceof URL ? null : input;

    let url = await assertPublicUrl(request ? request.url : (input as string | URL), options);

    const mode = init.redirect ?? request?.redirect ?? 'follow';

    if (mode !== 'follow') {
      return baseFetch(request ? new Request(url, request) : url, init);
    }

    let currentInit: RequestInit = { ...init, redirect: 'manual' };

    for (let hop = 0; ; hop++) {
      const response = await baseFetch(request && hop === 0 ? new Request(url, request) : url, currentInit);
      const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;

      if (!location) {
        return response;
      }

      await response.body?.cancel().catch(() => undefined);

      if (hop >= maxRedirects) {
        throw new UnsafeUrlError('Too many redirects.', 'redirects');
      }

      const next = await assertPublicUrl(new URL(location, url), options);

      // 303 (and 301/302 after a POST) turn into a GET without a body, as browsers do.
      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) && currentInit.method === 'POST')
      ) {
        currentInit = { ...currentInit, method: 'GET', body: undefined };
      }

      // Credentials never follow a redirect to another origin.
      if (next.origin !== url.origin && currentInit.headers) {
        const headers = new Headers(currentInit.headers);
        headers.delete('authorization');
        headers.delete('cookie');
        headers.delete('x-api-key');
        currentInit = { ...currentInit, headers };
      }

      url = next;
    }
  };
}
