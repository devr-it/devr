import { describe, expect, it } from 'vitest';
import { configuredOrigin, publicDomain } from './public-origin';
import { emailBaseUrl } from '~/lib/.server/email';

describe('the server’s public address', () => {
  it('is https, except plain http for a local address', () => {
    expect(configuredOrigin({ PUBLIC_HOST: 'devr.example.com' })).toBe('https://devr.example.com');
    expect(configuredOrigin({ PUBLIC_HOST: 'http://devr.example.com' })).toBe('https://devr.example.com');
    expect(configuredOrigin({ PUBLIC_HOST: 'http://localhost:5173' })).toBe('http://localhost:5173');
    expect(configuredOrigin({ PUBLIC_HOST: ' ' })).toBeNull();
    expect(configuredOrigin({ PUBLIC_HOST: 'https://' })).toBeNull();
  });

  it('gives emails this server’s address, never another site’s', () => {
    const request = new Request('http://internal:5173/forgot', {
      headers: { Host: 'studio.example.com', 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'evil.example' },
    });

    expect(emailBaseUrl({ PUBLIC_HOST: 'http://localhost:5173' }, request)).toBe('http://localhost:5173');
    expect(emailBaseUrl({ STUDIO_URL: 'https://other.example.com' }, request)).toBe('https://studio.example.com');
    expect(emailBaseUrl({ STUDIO_URL: 'https://studio.example.com/' })).toBe('https://studio.example.com');
    expect(emailBaseUrl({})).toBe('http://localhost:5173');
  });

  it('has a domain only when it is a real name', () => {
    expect(publicDomain({ PUBLIC_HOST: 'devr.example.com:8443' })).toBe('devr.example.com');
    expect(publicDomain({ PUBLIC_HOST: 'localhost', STUDIO_URL: 'http://10.0.0.5:5173' })).toBeNull();
  });
});
