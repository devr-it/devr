/*
 * Security headers added to every response. Chosen to leave WebContainers and
 * the in-app preview working: COOP/COEP stay as entry.server.tsx sets them, and
 * no Permissions-Policy is sent so generated apps can still use the camera or
 * location inside the preview.
 */
export function withSecurityHeaders(request: Request, response: Response): Response {
  // Switching-protocol responses and opaque redirects cannot be re-wrapped.
  if (response.status === 101 || response.type === 'opaqueredirect') {
    return response;
  }

  const secured = new Response(response.body, response);
  const headers = secured.headers;

  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');

  // Studio pages may be framed only by Studio itself (clickjacking protection).
  headers.set('X-Frame-Options', 'SAMEORIGIN');

  if (!headers.has('Content-Security-Policy')) {
    headers.set('Content-Security-Policy', "frame-ancestors 'self'; base-uri 'self'; object-src 'none'");
  }

  const forwardedProto = request.headers.get('X-Forwarded-Proto')?.split(',')[0].trim();
  const https = forwardedProto ? forwardedProto === 'https' : new URL(request.url).protocol === 'https:';

  if (https) {
    headers.set('Strict-Transport-Security', 'max-age=31536000');
  }

  // Signed-in pages and API answers must never be stored by shared caches.
  const contentType = headers.get('Content-Type') ?? '';
  const pathname = new URL(request.url).pathname;

  if (!headers.has('Cache-Control') && (contentType.includes('text/html') || pathname.startsWith('/api/'))) {
    headers.set('Cache-Control', 'private, no-store');
  }

  return secured;
}
