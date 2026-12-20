import { describe, expect, it } from 'vitest';
import {
  canDisconnect,
  decideSignIn,
  isOAuthProvider,
  noAccountMessage,
  parseIntent,
  safeReturnPath,
  type KnownPerson,
  type SignInFacts,
} from './oauth';

describe('safeReturnPath', () => {
  it('keeps paths on this site, with their query and hash', () => {
    expect(safeReturnPath('/projects')).toBe('/projects');
    expect(safeReturnPath('/chat/42?tab=code#top')).toBe('/chat/42?tab=code#top');
    expect(safeReturnPath('/settings/account')).toBe('/settings/account');
  });

  it('turns anything that could leave the site into "/"', () => {
    for (const value of [
      'https://evil.example',
      '//evil.example/path',
      '/\\evil.example',
      '\\\\evil.example',
      'javascript:alert(1)',
      'projects',
      '',
      '/ok\nSet-Cookie: x=1',
      '/\t/evil.example',
      `/${'a'.repeat(2100)}`,
      null,
      undefined,
      42,
    ]) {
      expect(safeReturnPath(value)).toBe('/');
    }
  });

  it('normalizes dot segments without escaping the origin', () => {
    expect(safeReturnPath('/a/../b')).toBe('/b');
    expect(safeReturnPath('/../../etc')).toBe('/etc');
  });
});

describe('isOAuthProvider', () => {
  it('knows only Google and GitHub', () => {
    expect(isOAuthProvider('google')).toBe(true);
    expect(isOAuthProvider('github')).toBe(true);
    expect(isOAuthProvider('gitlab')).toBe(false);
    expect(isOAuthProvider(undefined)).toBe(false);
  });
});

describe('decideSignIn', () => {
  const ada: KnownPerson = { id: 'u-ada', email: 'ada@example.com', disabled: false };

  const facts = (over: Partial<SignInFacts>): SignInFacts => ({
    email: 'ada@example.com',
    linked: null,
    byEmail: null,
    inviteForEmail: null,
    ...over,
  });

  it('signs in the person already linked to the provider account, without linking again', () => {
    expect(decideSignIn(facts({ linked: ada }))).toEqual({ kind: 'signin', userId: 'u-ada', link: false });
  });

  it('prefers the linked person over an email match (provider + subject first)', () => {
    const other: KnownPerson = { id: 'u-other', email: 'ada@example.com', disabled: false };
    expect(decideSignIn(facts({ linked: other, byEmail: ada }))).toMatchObject({ userId: 'u-other' });
  });

  it('signs in and links an existing person whose email matches the verified email', () => {
    expect(decideSignIn(facts({ byEmail: ada }))).toEqual({ kind: 'signin', userId: 'u-ada', link: true });
  });

  it('never simply links an account whose email was not confirmed', () => {
    const unconfirmed = { ...ada, emailUnverified: true };
    expect(decideSignIn(facts({ byEmail: { ...unconfirmed, soleOwner: true } }))).toEqual({
      kind: 'signin',
      userId: 'u-ada',
      link: true,
      takeover: true,
    });
    expect(decideSignIn(facts({ byEmail: { ...unconfirmed, soleOwner: false } }))).toMatchObject({
      kind: 'refuse',
      reason: 'unverified-account',
    });
  });

  it('refuses disabled people, linked or matched by email', () => {
    const off = { ...ada, disabled: true };
    expect(decideSignIn(facts({ linked: off }))).toMatchObject({ kind: 'refuse', reason: 'disabled' });
    expect(decideSignIn(facts({ byEmail: off }))).toMatchObject({ kind: 'refuse', reason: 'disabled' });
  });

  it('creates the account from a pending invitation for that email', () => {
    const invite = { email: 'ada@example.com', role: 'admin' as const };
    expect(decideSignIn(facts({ inviteForEmail: invite }))).toEqual({ kind: 'join', invite });
  });

  it('refuses everyone else with the friendly message, and creates nothing', () => {
    const decision = decideSignIn(facts({ email: 'stranger@example.test' }));

    expect(decision).toEqual({
      kind: 'refuse',
      reason: 'no-account',
      message: noAccountMessage('stranger@example.test'),
    });
    expect(noAccountMessage('stranger@example.test')).toBe(
      'No Devr account for stranger@example.test. Ask your team owner for an invitation.',
    );
  });

  describe('started from an invitation link', () => {
    const invite = { email: 'Ada@Example.com', role: 'member' as const };

    it('accepts it when the provider email matches the invited email (case-insensitive)', () => {
      expect(decideSignIn(facts({ inviteFromLink: invite }))).toEqual({ kind: 'join', invite });
    });

    it('refuses a different email with a clear message', () => {
      const decision = decideSignIn(facts({ email: 'someone@example.test', inviteFromLink: invite }));

      expect(decision).toMatchObject({ kind: 'refuse', reason: 'invite-mismatch' });
      expect(decision.kind === 'refuse' && decision.message).toMatch(/Ada@Example.com.*someone@example.test/);
    });

    it('does not fall back to another pending invitation when the link email does not match', () => {
      const decision = decideSignIn(
        facts({
          email: 'someone@example.test',
          inviteFromLink: invite,
          inviteForEmail: { email: 'someone@example.test', role: 'admin' },
        }),
      );

      expect(decision).toMatchObject({ kind: 'refuse', reason: 'invite-mismatch' });
    });

    it('refuses a used or expired link, unless the person already has an account', () => {
      expect(decideSignIn(facts({ inviteFromLink: null }))).toMatchObject({ reason: 'invite-invalid' });
      expect(decideSignIn(facts({ inviteFromLink: null, byEmail: ada }))).toMatchObject({ kind: 'signin' });
    });
  });
});

describe('decideSignIn from the signup page (Devr Cloud)', () => {
  const ada: KnownPerson = { id: 'u-ada', email: 'ada@example.com', disabled: false };
  const base: SignInFacts = { email: 'new@example.test', linked: null, byEmail: null, inviteForEmail: null };

  it('creates a new organization for an email with no account, only where signup is open', () => {
    expect(decideSignIn({ ...base, intent: 'signup', signupOpen: true })).toEqual({ kind: 'signup' });
    expect(decideSignIn({ ...base, intent: 'signup', signupOpen: false })).toMatchObject({ reason: 'no-account' });
    expect(decideSignIn({ ...base, intent: 'signin', signupOpen: true })).toMatchObject({ reason: 'no-account' });
  });

  it('signs in an email that already has an account; never a second account', () => {
    expect(decideSignIn({ ...base, email: ada.email, byEmail: ada, intent: 'signup', signupOpen: true })).toEqual({
      kind: 'signin',
      userId: 'u-ada',
      link: true,
    });
    expect(decideSignIn({ ...base, linked: ada, intent: 'signup', signupOpen: true })).toMatchObject({
      kind: 'signin',
    });
  });

  it('does not pull a new person into an organization that invited their address, unless they open the link', () => {
    const invite = { email: 'new@example.test', role: 'member' as const };

    expect(decideSignIn({ ...base, inviteForEmail: invite, intent: 'signup', signupOpen: true })).toEqual({
      kind: 'signup',
    });
    expect(decideSignIn({ ...base, inviteFromLink: invite, intent: 'signup', signupOpen: true })).toEqual({
      kind: 'join',
      invite,
    });
  });

  it('reads the intent strictly: anything but "signup" is a sign-in', () => {
    expect(parseIntent('signup')).toBe('signup');

    for (const value of ['SIGNUP', 'signin', '', null, undefined, 1, {}]) {
      expect(parseIntent(value)).toBe('signin');
    }
  });
});

describe('canDisconnect', () => {
  it('needs a password or another linked account', () => {
    expect(canDisconnect({ hasPassword: true, identities: [1] })).toBe(true);
    expect(canDisconnect({ hasPassword: false, identities: [1, 2] })).toBe(true);
    expect(canDisconnect({ hasPassword: false, identities: [1] })).toBe(false);
  });
});
