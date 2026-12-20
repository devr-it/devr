/*
 * "Continue with Google" and "Continue with GitHub": the parts the browser and
 * the server share (names, which path a sign-in may return to, and who may
 * sign in). The provider calls and the database work are in
 * app/lib/.server/team/oauth.ts and oauth-signin.ts.
 *
 * Who may sign in with a provider:
 *  - someone already linked to that provider account (provider + subject),
 *  - an existing person whose email matches the provider's verified email
 *    (the provider account is then linked to them). If that account's email was
 *    never confirmed (an email signup on Devr Cloud), anyone could have made it,
 *    so it is never simply linked: when it owns an organization nobody else has
 *    joined, the provider's verified owner of the address takes it over (its
 *    password and sessions stop working); otherwise sign-in is refused,
 *  - someone with a pending invitation for that email (the account is created
 *    and the invitation accepted, with the invitation's role).
 *  - Devr Cloud only, from /signup (intent "signup"): anyone else gets a new
 *    organization of their own (a pending invitation counts only through its link). An email that already has an account is
 *    signed in to it instead; a second account is never created.
 * Everyone else is refused and nothing is created. Disabled people are refused.
 */

/**
 * Why the person pressed the button: sign in to an account, sign up for a new one (Devr Cloud), or,
 * already signed in, confirm it is them before handing over ownership (nobody is signed in or created).
 */
export type OAuthIntent = 'signin' | 'signup' | 'confirm';

export function parseIntent(value: unknown): OAuthIntent {
  return value === 'signup' || value === 'confirm' ? value : 'signin';
}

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

  /** Signed up with this email and never confirmed it (Devr Cloud). */
  emailUnverified?: boolean;

  /** Owns an organization that has no other people in it (nothing to take over but their own). */
  soleOwner?: boolean;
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

  /** "signup" when started from /signup; only counts where signup is open (signupOpen). */
  intent?: OAuthIntent;

  /** This server lets anyone sign up (Devr Cloud). */
  signupOpen?: boolean;
}

/*
 * takeover: the account's email was never confirmed; the provider proved who owns
 * it, so the account is reset to them (unusable password, every session ended,
 * email marked confirmed) before the provider account is linked.
 */
export type SignInDecision =
  | { kind: 'signin'; userId: string; link: boolean; takeover?: true }
  | { kind: 'join'; invite: PendingInvite }
  | { kind: 'signup' }
  | { kind: 'refuse'; reason: RefusalReason; message: string };

export type RefusalReason = 'no-account' | 'disabled' | 'invite-invalid' | 'invite-mismatch' | 'unverified-account';

export const unverifiedAccountMessage = (email: string) =>
  `The Devr account for ${email} has not confirmed its email yet, so it can’t be linked to this sign-in. Sign in with its password and confirm the email, or use “Forgot password?” on the sign-in page to get a link at ${email}.`;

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

  const signIn = (person: KnownPerson, link: boolean): SignInDecision => {
    if (person.disabled) {
      return { kind: 'refuse', reason: 'disabled', message: DISABLED_MESSAGE };
    }

    /*
     * Linking by email trusts that the account's owner controls the address. An
     * unconfirmed account may have been made by someone else to wait for its owner:
     * the provider's verified owner takes it over only when that harms nobody else.
     */
    if (link && person.emailUnverified) {
      return person.soleOwner
        ? { kind: 'signin', userId: person.id, link, takeover: true }
        : { kind: 'refuse', reason: 'unverified-account', message: unverifiedAccountMessage(email) };
    }

    return { kind: 'signin', userId: person.id, link };
  };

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

  /*
   * Signing up (Devr Cloud) makes the person's own organization: an invitation
   * someone sent to this email is only accepted through its link, so nobody can
   * pull a new person into their organization just by inviting their address.
   */
  if (facts.intent === 'signup' && facts.signupOpen && facts.inviteFromLink === undefined) {
    return { kind: 'signup' };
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

/**
 * How the owner confirms a handover: their password, or, when they have none, signing in
 * again with a Google / GitHub account connected to them (`confirmed` for a few minutes after).
 */
export type HandoverConfirmation =
  { method: 'password' } | { method: 'provider'; providers: OAuthProvider[]; confirmed: boolean };

/** A method can be removed only while another way to sign in remains. */
export function canDisconnect(methods: { hasPassword: boolean; identities: readonly unknown[] }): boolean {
  return methods.hasPassword || methods.identities.length > 1;
}
