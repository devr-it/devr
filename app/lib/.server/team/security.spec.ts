import { describe, expect, it } from 'vitest';
import { withSecurityHeaders } from './headers';
import { decryptSecret, encryptSecret, hasSecretKey, maskSecret, SecretKeyMissingError } from './secrets';
import { clientIp, describeUserAgent, isThrottled, THROTTLE_LIMITS } from './security';

describe('sign-in throttling', () => {
  it('allows a few mistakes', () => {
    expect(isThrottled({ pair: THROTTLE_LIMITS.pair - 1, ip: 0, email: 0 })).toBe(false);
  });

  it('blocks the same email from the same machine after the limit', () => {
    expect(isThrottled({ pair: THROTTLE_LIMITS.pair, ip: THROTTLE_LIMITS.pair, email: THROTTLE_LIMITS.pair })).toBe(
      true,
    );
  });

  it('blocks one machine guessing many accounts', () => {
    expect(isThrottled({ pair: 1, ip: THROTTLE_LIMITS.ip, email: 1 })).toBe(true);
  });

  it('blocks distributed guessing at one account', () => {
    expect(isThrottled({ pair: 0, ip: 0, email: THROTTLE_LIMITS.email })).toBe(true);
  });
});

describe('request metadata', () => {
  it('prefers X-Real-IP, then the first X-Forwarded-For entry', () => {
    expect(clientIp(new Request('https://x/', { headers: { 'X-Real-IP': '1.2.3.4' } }))).toBe('1.2.3.4');
    expect(clientIp(new Request('https://x/', { headers: { 'X-Forwarded-For': '5.6.7.8, 10.0.0.1' } }))).toBe(
      '5.6.7.8',
    );
    expect(clientIp(new Request('https://x/'))).toBe('unknown');
  });

  it('names common browsers and systems', () => {
    expect(
      describeUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      ),
    ).toBe('Chrome on macOS');
    expect(
      describeUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Safari on iOS');
    expect(describeUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Safari/537.36 Edg/131.0')).toBe(
      'Edge on Windows',
    );
    expect(describeUserAgent('')).toBe('Unknown device');
  });
});

describe('team secrets', () => {
  const env = { TEAM_SECRET_KEY: 'a'.repeat(48) };

  it('round-trips and never stores the plaintext', async () => {
    const sealed = await encryptSecret(env, 'nfp_super_secret_token', 'deploy:netlify');

    expect(sealed.startsWith('v1.')).toBe(true);
    expect(sealed).not.toContain('super_secret');
    expect(await decryptSecret(env, sealed, 'deploy:netlify')).toBe('nfp_super_secret_token');
  });

  it('uses a fresh IV every time', async () => {
    expect(await encryptSecret(env, 'same')).not.toBe(await encryptSecret(env, 'same'));
  });

  it('refuses a ciphertext moved to another context or decrypted with another key', async () => {
    const sealed = await encryptSecret(env, 'value', 'deploy:netlify');

    await expect(decryptSecret(env, sealed, 'deploy:vercel')).rejects.toThrow();
    await expect(decryptSecret({ TEAM_SECRET_KEY: 'b'.repeat(48) }, sealed, 'deploy:netlify')).rejects.toThrow();
  });

  it('requires a long enough key', async () => {
    expect(hasSecretKey({ TEAM_SECRET_KEY: 'short' })).toBe(false);
    await expect(encryptSecret({}, 'x')).rejects.toBeInstanceOf(SecretKeyMissingError);
  });

  it('masks secrets for display', () => {
    expect(maskSecret('sk-ant-api03-abcdefgh1234')).toBe('sk-a…1234');
    expect(maskSecret('short')).toBe('••••');
  });
});

describe('security headers', () => {
  it('adds hardening headers and HSTS behind an https proxy', () => {
    const request = new Request('http://internal/team', { headers: { 'X-Forwarded-Proto': 'https' } });

    const response = withSecurityHeaders(
      request,
      new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }),
    );

    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
    expect(response.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'self'");
    expect(response.headers.get('Strict-Transport-Security')).toContain('max-age=');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('leaves static asset caching alone and skips HSTS on plain http', () => {
    const request = new Request('http://localhost/assets/app.js');

    const response = withSecurityHeaders(
      request,
      new Response('x', { headers: { 'Content-Type': 'text/javascript', 'Cache-Control': 'max-age=31536000' } }),
    );

    expect(response.headers.get('Cache-Control')).toBe('max-age=31536000');
    expect(response.headers.has('Strict-Transport-Security')).toBe(false);
  });
});
