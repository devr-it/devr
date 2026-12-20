import { describe, expect, it } from 'vitest';
import { clearFlowCookie, flowCookie, openRouterAuthUrl, pkcePair, readFlowCookie } from './openrouter-connect';

describe('Sign in with OpenRouter', () => {
  it('makes an S256 challenge that matches the verifier', async () => {
    const { verifier, challenge } = await pkcePair();
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));

    const expected = btoa(String.fromCharCode(...digest))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    expect(challenge).toBe(expected);
    expect(verifier.length).toBeGreaterThanOrEqual(43);
  });

  it('sends the challenge and state, never the verifier', async () => {
    const { verifier, challenge } = await pkcePair();

    const url = new URL(
      openRouterAuthUrl({ callbackUrl: 'https://studio.test/api/my-keys/openrouter', challenge, state: 's1' }),
    );

    expect(url.origin + url.pathname).toBe('https://openrouter.ai/auth');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe('s1');
    expect(url.toString()).not.toContain(verifier);
  });

  it('round-trips the flow cookie and keeps it HttpOnly', () => {
    const cookie = flowCookie({ state: 's', verifier: 'v', userId: 'u' }, '/api/my-keys/openrouter', true);

    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(readFlowCookie(`a=b; ${cookie.split(';')[0]}`)).toEqual({ state: 's', verifier: 'v', userId: 'u' });
    expect(readFlowCookie(clearFlowCookie('/x', false).split(';')[0])).toBeNull();
  });
});
