import { describe, expect, it } from 'vitest';
import { clearSessionCookies, readSessionToken, sessionCookie } from './auth';

const request = (url: string, cookie?: string, proto?: string) =>
  new Request(url, {
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(proto ? { 'X-Forwarded-Proto': proto } : {}) },
  });

describe('session cookie', () => {
  it('uses the __Host- prefix over HTTPS, so a neighbouring app cannot read or plant it', () => {
    const cookie = sessionCookie(request('https://devr.it/'), 'abc');

    expect(cookie).toMatch(/^__Host-devr_session=abc; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
    expect(cookie).not.toMatch(/Domain=/i);
    expect(sessionCookie(request('http://internal/', undefined, 'https'), 'abc')).toMatch(/^__Host-devr_session=/);
  });

  it('over HTTPS reads only the __Host- cookie, never one an app could set for the whole domain', () => {
    const https = 'https://devr.it/';

    expect(readSessionToken(request(https, '__Host-devr_session=real'))).toBe('real');
    expect(readSessionToken(request(https, 'devr_team_session=planted'))).toBeUndefined();
    expect(readSessionToken(request(https, 'devr_team_session=planted; __Host-devr_session=real'))).toBe('real');
  });

  it('plain-HTTP installs (local development) use a cookie without the prefix', () => {
    const http = 'http://localhost:5173/';

    expect(sessionCookie(request(http), 'abc')).toMatch(/^devr_team_session=abc;/);
    expect(readSessionToken(request(http, 'devr_team_session=a'))).toBe('a');
    expect(readSessionToken(request(http, '__Host-devr_session=x'))).toBeUndefined();
  });

  it('signing out clears the cookie under both names', () => {
    const cleared = clearSessionCookies(request('https://devr.it/')).getSetCookie();

    expect(cleared.map((value) => value.split('=')[0])).toEqual(['__Host-devr_session', 'devr_team_session']);
    expect(cleared.every((value) => value.includes('Max-Age=0'))).toBe(true);
  });
});
