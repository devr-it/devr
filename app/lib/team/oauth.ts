/*
 * "Continue with Google" and "Continue with GitHub": the parts the browser and
 * the server share (names, which path a sign-in may return to, and who may
 * sign in). The provider calls and the database work are in
 * app/lib/.server/team/oauth.ts and oauth-signin.ts.
 *
 * Who may sign in with a provider (devr.it has one organization, so this must
 * never open sign-up to anyone):
 *  - someone already linked to that provider account (provider + subject),
 *  - an existing person whose email matches the provider's verified email
 *    (the provider account is then linked to them),
 *  - someone with a pending invitation for that email (the account is created
 *    and the invitation accepted, with the invitation's role).
 * Everyone else is refused and nothing is created. Disabled people are refused.
 */

export const OAUTH_PROVIDERS = ['google', 'github'] as const;

export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];

export const OAUTH_PROVIDER_LABELS: Record<OAuthProvider, string> = {
  google: 'Google',
  github: 'GitHub',
};

export function isOAuthProvider(value: unknown): value is OAuthProvider {
  return typeof value === 'string' && (OAUTH_PROVIDERS as readonly string[]).includes(value);
}

/**
 * Where to go after signing in: only a path on this site ("/projects?tab=1").
 * Anything else (another site, "//host", "/\host", a scheme, control
 * characters, an over-long value) becomes "/".
 */
export function safeReturnPath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2000) {
    return '/';
  }

  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) {
    return '/';
  }

  if (/[\u0000-\u001f\u007f]/.test(value)) {
    return '/';
  }

  try {
    const base = 'https://return.invalid';
    const resolved = new URL(value, base);

    if (resolved.origin !== base) {
      return '/';
    }

    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return '/';
  }
}

/* ---------- who may sign in ---------- */

export interface KnownPerson {
  id: string;
  email: string;
  disabled: boolean;
}

export interface PendingInvite {
  email: string;
  role: 'admin' | 'member';
}

export interface SignInFacts {
  /** The provider's verified email, normalized (lowercase, trimmed). */
  email: string;

  /** The person already linked to this provider account, if any. */
  linked: KnownPerson | null;

  /** The person whose email is the provider's verified email, if any. */
  byEmail: KnownPerson | null;

  /** The pending, unexpired invitation for this email, if any. */
  inviteForEmail: PendingInvite | null;

  /**
   * Started from an invitation link (/invite/:token): that invitation, or null
   * when the link is no longer valid. Undefined when not started from one.
   */
  inviteFromLink?: PendingInvite | null;
}

export type SignInDecision =
  | { kind: 'signin'; userId: string; link: boolean }
  | { kind: 'join'; invite: PendingInvite }
  | { kind: 'refuse'; reason: RefusalReason; message: string };

export type RefusalReason = 'no-account' | 'disabled' | 'invite-invalid' | 'invite-mismatch';

export const noAccountMessage = (email: string) =>
  `No Devr account for ${email}. Ask your team owner for an invitation.`;

export const DISABLED_MESSAGE = 'Your access to this team has been removed. Ask your team owner if this is a mistake.';

export const INVITE_INVALID_MESSAGE = 'This invite link is no longer valid. Ask your admin for a new one.';

export const inviteMismatchMessage = (invited: string, used: string) =>
  `This invitation is for ${invited}, but you signed in as ${used}. Continue with the account for ${invited}, or use the form with your password.`;

const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The rules above, without any I/O, so they can be tested directly. */
export function decideSignIn(facts: SignInFacts): SignInDecision {
  const email = facts.email.trim().toLowerCase();

  const signIn = (person: KnownPerson, link: boolean): SignInDecision =>
    person.disabled
      ? { kind: 'refuse', reason: 'disabled', message: DISABLED_MESSAGE }
      : { kind: 'signin', userId: person.id, link };

  if (facts.inviteFromLink !== undefined) {
    const invite = facts.inviteFromLink;

    if (!invite) {
      // The invitation was used or withdrawn; someone who already has an account can still sign in.
      if (facts.linked) {
        return signIn(facts.linked, false);
      }

      if (facts.byEmail) {
        return signIn(facts.byEmail, true);
      }

      return { kind: 'refuse', reason: 'invite-invalid', message: INVITE_INVALID_MESSAGE };
    }

    if (!sameEmail(invite.email, email)) {
      return { kind: 'refuse', reason: 'invite-mismatch', message: inviteMismatchMessage(invite.email, email) };
    }
  }

  if (facts.linked) {
    return signIn(facts.linked, false);
  }

  if (facts.byEmail) {
    return signIn(facts.byEmail, true);
  }

  const invite = facts.inviteFromLink ?? facts.inviteForEmail;

  if (invite && sameEmail(invite.email, email)) {
    return { kind: 'join', invite };
  }

  return { kind: 'refuse', reason: 'no-account', message: noAccountMessage(email) };
}

/** A linked sign-in method, as Settings → Account shows it. */
export interface LinkedIdentity {
  provider: OAuthProvider;
  subject: string;
  email: string;
  createdAt: string;
}

export interface SignInMethods {
  hasPassword: boolean;
  identities: LinkedIdentity[];

  /** Providers this server offers (their client id and secret are set). */
  available: OAuthProvider[];
}

/** A method can be removed only while another way to sign in remains. */
export function canDisconnect(methods: { hasPassword: boolean; identities: readonly unknown[] }): boolean {
  return methods.hasPassword || methods.identities.length > 1;
}
