/** The address people use to reach this Studio (behind a proxy, from its forwarded headers). */
export function publicOrigin(request: Request): string {
  const url = new URL(request.url);
  const host = request.headers.get('X-Forwarded-Host')?.split(',')[0].trim() || request.headers.get('Host') || url.host;
  const proto = request.headers.get('X-Forwarded-Proto')?.split(',')[0].trim() || url.protocol.replace(':', '');

  return `${proto}://${host}`;
}
