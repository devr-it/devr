/*
 * This server's public address as the owner configured it, shared by everything that needs an
 * absolute address: sign-in callbacks, links in emails and the default email sender.
 */

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

export const isLoopback = (hostname: string) =>
  hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname.endsWith('.localhost');

/**
 * PUBLIC_HOST as an origin ("devr.example.com" → https://devr.example.com), or null when it is
 * missing or unreadable. Plain http only for a local address (http://localhost:5173).
 */
export function configuredOrigin(env: Record<string, unknown>): string | null {
  const configured = text(env.PUBLIC_HOST);

  if (!configured) {
    return null;
  }

  try {
    const url = new URL(configured.includes('://') ? configured : `https://${configured}`);

    return url.protocol === 'http:' && isLoopback(url.hostname) ? url.origin : `https://${url.host}`;
  } catch {
    return null;
  }
}

/** STUDIO_URL's origin (install.sh writes it), or null. */
export function studioUrlOrigin(env: Record<string, unknown>): string | null {
  try {
    const url = new URL(text(env.STUDIO_URL));

    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

/** The domain name this server is reached at (no localhost, no IP address), or null. */
export function publicDomain(env: Record<string, unknown>): string | null {
  for (const origin of [configuredOrigin(env), studioUrlOrigin(env)]) {
    const hostname = origin ? new URL(origin).hostname : '';

    if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]+$/i.test(hostname) && !isLoopback(hostname)) {
      return hostname;
    }
  }

  return null;
}
