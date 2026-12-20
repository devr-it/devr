import { describe, expect, it } from 'vitest';
import { canonicalRedirect } from './canonical-host';

const env = {
  PUBLIC_HOST: 'devr.it',
  RAILWAY_PUBLIC_DOMAIN: 'studio.up.railway.app',
  ALLOWED_HOSTS: 'devr.it,www.devr.it',
};

describe('canonicalRedirect', () => {
  it('moves page loads on the other names to the public address', () => {
    const fromPlatform = canonicalRedirect(new Request('https://studio.up.railway.app/settings?tab=team'), env);
    expect(fromPlatform?.status).toBe(301);
    expect(fromPlatform?.headers.get('Location')).toBe('https://devr.it/settings?tab=team');
    expect(canonicalRedirect(new Request('https://www.devr.it/'), env)?.headers.get('Location')).toBe(
      'https://devr.it/',
    );
  });

  it('leaves the public address, the health check, changes and unknown hosts alone', () => {
    expect(canonicalRedirect(new Request('https://devr.it/'), env)).toBeNull();
    expect(canonicalRedirect(new Request('https://studio.up.railway.app/api/health'), env)).toBeNull();
    expect(
      canonicalRedirect(new Request('https://studio.up.railway.app/api/chat', { method: 'POST' }), env),
    ).toBeNull();
    expect(canonicalRedirect(new Request('http://studio.railway.internal/'), env)).toBeNull();
    expect(canonicalRedirect(new Request('https://studio.up.railway.app/'), {})).toBeNull();
  });
});
