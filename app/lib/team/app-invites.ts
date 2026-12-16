import { appEndpoint } from './app-address';

/*
 * Invites to a published app (Apps → People): links and status. Pure, so the
 * rules are unit tested; the database side and the email (Devr's mailer,
 * app/lib/.server/email) are in app/lib/.server/team/app-invites.ts, and the
 * app host redeems the link (apphost/invites.mjs).
 */

export const INVITE_DAYS = 7;

/** Invites and resends one person may send in an hour, across all apps. */
export const INVITES_PER_HOUR = 30;

/** Invites one app may receive in a day (both environments). */
export const INVITES_PER_APP_PER_DAY = 200;

/** Seconds before the same invite can be sent again. */
export const RESEND_COOLDOWN_SECONDS = 60;

export type InviteStatus = 'pending' | 'accepted' | 'expired' | 'cancelled';

export interface AppInvite {
  id: string;
  email: string;
  role: string;
  status: InviteStatus;
  invitedBy: string;
  emailed: boolean;
  sentAt: string;
  expiresAt: string;
  acceptedAt: string | null;
}

export function inviteStatus(
  row: { accepted_at?: string | Date | null; revoked_at?: string | Date | null; expires_at: string | Date },
  now = Date.now(),
): InviteStatus {
  if (row.accepted_at) {
    return 'accepted';
  }

  if (row.revoked_at) {
    return 'cancelled';
  }

  return new Date(row.expires_at).getTime() <= now ? 'expired' : 'pending';
}

/** The link the app host answers: <app address>_api/auth/invite?token=... */
export function inviteLink(appAddress: string, token: string): string {
  return appEndpoint(appAddress, `_api/auth/invite?token=${encodeURIComponent(token)}`);
}
