/*
 * "Signed in as …" right after signing in. Someone with several accounts (or several
 * Google / GitHub accounts) can land in one they didn't mean to, so every way in says
 * once which account and team is now active. The server leaves a short-lived cookie
 * with the reason only, never an address; the next page reads it, clears it and takes
 * the account from its own data (SignedInNotice).
 */

export const SIGNED_IN_COOKIE = 'devr_signed_in';

/**
 * in: just signed in. existing: pressed "sign up", but the email already had an account.
 * already: opened the sign-in or sign-up page while signed in.
 */
export const SIGNED_IN_REASONS = ['in', 'existing', 'already'] as const;

export type SignedInReason = (typeof SIGNED_IN_REASONS)[number];

/** The Set-Cookie value. Readable by the page (no HttpOnly): it holds nothing private. */
export function signedInCookie(reason: SignedInReason, secure: boolean): string {
  return `${SIGNED_IN_COOKIE}=${reason}; Path=/; SameSite=Lax; Max-Age=60${secure ? '; Secure' : ''}`;
}

export const CLEAR_SIGNED_IN_COOKIE = `${SIGNED_IN_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0`;

export function readSignedInReason(cookies: string): SignedInReason | null {
  for (const part of cookies.split(';')) {
    const [name, value] = part.trim().split('=');

    if (name === SIGNED_IN_COOKIE) {
      return SIGNED_IN_REASONS.find((reason) => reason === value) ?? null;
    }
  }

  return null;
}

export function signedInMessage(reason: SignedInReason, account: { email: string; teamName?: string | null }): string {
  const who = `${account.email}${account.teamName ? ` (${account.teamName})` : ''}`;

  switch (reason) {
    case 'existing':
      return `You already had a Devr account, so we signed you in as ${who}.`;
    case 'already':
      return `You’re already signed in as ${who}. To use another account, sign out first.`;
    default:
      return `Signed in as ${who}.`;
  }
}
