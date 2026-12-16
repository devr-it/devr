import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { guardedFetch, UnsafeUrlError } from '~/lib/.server/net/public-url';

/*
 * /api/git-proxy/<host>/<path in the repository>
 *
 * The browser's git client cannot reach most git hosts directly (no CORS),
 * so clones go through here. The proxy is kept as narrow as a clone needs:
 *   - just the two read requests of a clone or fetch (see isGitReadPath); a
 *     push or any other path gets a 403;
 *   - public https hosts only, re-checked on each redirect, never loopback,
 *     private ranges or cloud metadata (guardedFetch);
 *   - a fixed set of headers in each direction, with credentials dropped once
 *     a redirect leaves the starting host.
 */

const fetchPublic = guardedFetch();

/** What a git client legitimately sends; everything else stays behind. */
const OUTBOUND = [
  'accept',
  'accept-encoding',
  'accept-language',
  'authorization',
  'cache-control',
  'content-type',
  'dnt',
  'pragma',
  'range',
  'user-agent',
  'x-requested-with',
];

/** What comes back to the client from the git host. */
const INBOUND = [
  'accept-ranges',
  'age',
  'cache-control',
  'content-language',
  'content-type',
  'date',
  'etag',
  'expires',
  'last-modified',
  'pragma',
  'server',
  'vary',
  'x-github-request-id',
];

/** Name the client reads to learn where a redirected repository now lives. */
const MOVED_TO = 'x-redirected-url';

/** Several hosts only answer smart-HTTP clients whose agent starts with "git/". */
const FALLBACK_AGENT = 'git/@isomorphic-git/cors-proxy';

/** host or host:port, nothing more (no user info, no path tricks). */
const HOST_PATTERN = /^[a-z0-9.-]+(?::\d{1,5})?$/i;

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': ['POST', 'GET', 'OPTIONS'].join(', '),
  'Access-Control-Allow-Headers': OUTBOUND.join(', '),
  'Access-Control-Expose-Headers': [...INBOUND, MOVED_TO].join(', '),
};

/**
 * True for `…/info/refs?service=git-upload-pack` and `…/git-upload-pack`,
 * the only two requests a clone or fetch makes.
 */
export function isGitReadPath(path: string, service: string | null): boolean {
  const [leaf, parent] = path.split('/').reverse();

  if (leaf === 'refs' && parent === 'info') {
    return service === 'git-upload-pack';
  }

  return leaf === 'git-upload-pack';
}

const deny = (status: number, error: string) => Response.json({ error }, { status, headers: CORS });

/** Copies the listed headers from one set into another. */
function pick(names: string[], from: Headers, into: Headers): Headers {
  names.forEach((name) => {
    const value = from.get(name);

    if (value !== null) {
      into.set(name, value);
    }
  });

  return into;
}

/** Splits "<host>/<rest>" at the first slash. */
function splitTarget(path: string): [host: string, rest: string] {
  const cut = path.indexOf('/');
  return cut === -1 ? [path, ''] : [path.slice(0, cut), path.slice(cut + 1)];
}

async function forward(request: Request, path: string | undefined): Promise<Response> {
  const verb = request.method;

  if (verb === 'OPTIONS') {
    return new Response(null, { status: 200, headers: { ...CORS, 'Access-Control-Max-Age': '86400' } });
  }

  if (!path) {
    return deny(400, 'Invalid proxy URL format');
  }

  const [host, rest] = splitTarget(path);
  const { search, searchParams } = new URL(request.url);

  if (!HOST_PATTERN.test(host)) {
    return deny(400, 'Invalid path format');
  }

  if (!isGitReadPath(rest, searchParams.get('service'))) {
    return deny(403, 'Only git clone requests can go through this proxy');
  }

  if (verb !== 'GET' && verb !== 'HEAD' && verb !== 'POST') {
    return deny(405, 'Method not allowed');
  }

  const destination = `https://${host}/${rest}${search}`;
  const outgoing = pick(OUTBOUND, request.headers, new Headers());

  if (!outgoing.get('user-agent')?.startsWith('git/')) {
    outgoing.set('user-agent', FALLBACK_AGENT);
  }

  // Streaming a POST body needs `duplex` on Node; the Workers RequestInit type lacks it.
  const init: RequestInit & { duplex?: 'half' } = { method: verb, headers: outgoing, redirect: 'follow' };

  if (verb === 'POST') {
    Object.assign(init, { body: request.body, duplex: 'half' });
  }

  try {
    const reply = await fetchPublic(destination, init);
    const headers = pick(INBOUND, reply.headers, new Headers(CORS));

    if (reply.url && reply.url !== destination) {
      headers.set(MOVED_TO, reply.url);
    }

    return new Response(reply.body, { status: reply.status, statusText: reply.statusText, headers });
  } catch (error) {
    const unsafe = error instanceof UnsafeUrlError;

    if (!unsafe) {
      console.error('Git proxy request failed:', error instanceof Error ? error.message : 'unknown');
    }

    // Internal addresses never leak into the answer; only the guard's own message does.
    const message = unsafe ? error.message : 'The git host could not be reached.';

    return Response.json({ error: 'Proxy error', message }, { status: unsafe ? 403 : 502, headers: CORS });
  }
}

export const action = ({ request, params }: ActionFunctionArgs) => forward(request, params['*']);

export const loader = ({ request, params }: LoaderFunctionArgs) => forward(request, params['*']);
