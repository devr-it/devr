import { describe, expect, it } from 'vitest';
import { readSignedInReason, signedInCookie, signedInMessage } from './signed-in-notice';
import { alreadySignedInHeaders, SECURE_SESSION_COOKIE, signedInHeaders } from '~/lib/.server/team/auth';

describe('the "signed in as" note', () => {
  it('goes with the session cookie, and holds only the reason', () => {
    const request = new Request('https://devr.example.com/login');
    const [session, note] = signedInHeaders(request, 'secret-token').getSetCookie();

    expect(session).toContain(`${SECURE_SESSION_COOKIE}=secret-token`);
    expect(note).toBe('devr_signed_in=in; Path=/; SameSite=Lax; Max-Age=60; Secure');
    expect(new Headers(alreadySignedInHeaders(request)).get('Set-Cookie')).toContain('devr_signed_in=already');
    expect(signedInCookie('in', false)).not.toContain('Secure');
  });

  it('is read back from the page’s cookies, ignoring anything else', () => {
    expect(readSignedInReason('a=1; devr_signed_in=existing; b=2')).toBe('existing');
    expect(readSignedInReason('devr_signed_in=<b>')).toBeNull();
    expect(readSignedInReason('a=1')).toBeNull();
  });

  it('names the account and the team', () => {
    const account = { email: 'sara@example.com', teamName: 'Sara’s team' };

    expect(signedInMessage('in', account)).toBe('Signed in as sara@example.com (Sara’s team).');
    expect(signedInMessage('in', { email: 'sara@example.com' })).toBe('Signed in as sara@example.com.');
    expect(signedInMessage('existing', account)).toMatch(/^You already had a Devr account/);
    expect(signedInMessage('already', account)).toMatch(/sign out first/);
  });
});
