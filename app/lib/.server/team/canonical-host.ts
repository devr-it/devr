/**
 * One public address for the Studio. With PUBLIC_HOST set (e.g. devr.it), page loads on the
 * Studio's other names (the platform address, www., anything in ALLOWED_HOSTS) move there, so
 * people sign in, and keep their session, on one site. The health check and requests that
 * change something are never redirected; hosts not in that list (internal ones) are left alone.
 */
export function canonicalRedirect(request: Request, env: Record<string, unknown>): Response | null {
  const target = hostOf(env.PUBLIC_HOST);

  if (!target || (request.method !== 'GET' && request.method !== 'HEAD')) {
    return null;
  }

  const url = new URL(request.url);
  const host = url.hostname.toLowerCase();

  if (host === target || url.pathname === '/api/health') {
    return null;
  }

  const aliases = new Set(
    [env.RAILWAY_PUBLIC_DOMAIN, `www.${target}`, ...String(env.ALLOWED_HOSTS ?? '').split(',')]
      .map(hostOf)
      .filter(Boolean),
  );

  if (!aliases.has(host)) {
    return null;
  }

  return new Response(null, {
    status: 301,
    headers: { Location: `https://${target}${url.pathname}${url.search}`, 'Cache-Control': 'no-store' },
  });
}

function hostOf(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';

  if (!raw) {
    return '';
  }

  try {
    return new URL(raw.includes('://') ? raw : `https://${raw}`).hostname;
  } catch {
    return '';
  }
}
