import { randomToken, sha256Hex } from './password';
import { audit, type RequestMeta } from './security';
import { normalizeEmail, withSystem } from './sql';
import { sendEmail, type MailContext } from '~/lib/.server/email';
import { passwordResetEmail } from '~/lib/.server/email/templates';

/*
 * "Forgot password?" on the sign-in page. Anyone can ask for a reset link
 * for an email address; the answer is the same whether or not an account
 * exists, and the account lookup, the token and the email all happen after
 * the answer (or in the same way either way), so neither the words nor the
 * timing reveal who has an account.
 *
 * - The link works once, for 30 minutes; only a SHA-256 hash of its token is
 *   stored (team_password_resets, self_service = true). A new request replaces
 *   the person's earlier requested link; an admin-made link keeps working.
 * - Limits per hour: 3 requests per email address, 10 per IP address.
 * - Redeeming it (reset.$token) signs out every session and sends a "your
 *   password was changed" notice.
 */

export const SELF_RESET_MINUTES = 30;
export const RESET_REQUEST_LIMITS = { perEmail: 3, perIp: 10, windowMinutes: 60 } as const;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type ResetRequestResult = { ok: true } | { ok: false; status: 400 | 429; error: string };

export const RESET_REQUEST_SENT =
  'If an account uses that email, we’ve sent it a link to reset the password. The link works for 30 minutes.';

/**
 * Records the request (for the limits) and, unless a limit is reached, sends
 * the link to the account with that email, if there is one.
 */
export async function requestPasswordReset(
  mail: MailContext,
  emailInput: unknown,
  meta: RequestMeta,
  baseUrl: string,
): Promise<ResetRequestResult> {
  const email = normalizeEmail(emailInput).slice(0, 320);

  if (!EMAIL.test(email)) {
    return { ok: false, status: 400, error: 'Enter a valid email address.' };
  }

  // Signed out, so no organization yet: the request limits are global (system path).
  const allowed = await withSystem(mail.env, 'auth.reset', async (sql) => {
    const [counts] = await sql<{ email: number; ip: number }[]>`
      select
        count(*) filter (where email = ${email})::int as email,
        count(*) filter (where ip = ${meta.ip})::int as ip
      from team_reset_requests
      where requested_at > now() - make_interval(mins => ${RESET_REQUEST_LIMITS.windowMinutes})
        and (email = ${email} or ip = ${meta.ip})
        and email not like 'signup:%'`;

    if ((counts?.email ?? 0) >= RESET_REQUEST_LIMITS.perEmail || (counts?.ip ?? 0) >= RESET_REQUEST_LIMITS.perIp) {
      return false;
    }

    await sql`insert into team_reset_requests (email, ip) values (${email}, ${meta.ip})`;
    await sql`delete from team_reset_requests where requested_at < now() - interval '1 day'`;

    return true;
  });

  if (!allowed) {
    return {
      ok: false,
      status: 429,
      error: 'Too many reset requests. Wait an hour and try again, or ask your team’s admin for a reset link.',
    };
  }

  const work = issueSelfServiceReset(mail, email, meta, baseUrl).catch(() => undefined);

  if (mail.waitUntil) {
    mail.waitUntil(work);
  } else {
    await work;
  }

  return { ok: true };
}

/** Creates the link and emails it, for an active account only. Exported for tests. */
export async function issueSelfServiceReset(
  mail: MailContext,
  email: string,
  meta: RequestMeta,
  baseUrl: string,
): Promise<'sent' | 'no-account'> {
  const token = randomToken();
  const tokenHash = await sha256Hex(token);

  const user = await withSystem(mail.env, 'auth.reset', async (sql) => {
    const [row] = await sql<{ id: string; name: string; org_id: string }[]>`
      select id, name, org_id from team_users where email = ${email} and disabled = false`;

    await audit(sql, {
      actorId: row?.id ?? null,
      actorEmail: email,
      action: 'reset.request',
      ip: meta.ip,
      detail: row ? null : { reason: 'unknown-email' },
    });

    if (!row) {
      return null;
    }

    await sql`delete from team_password_resets where user_id = ${row.id} and used_at is null and self_service`;
    await sql`
      insert into team_password_resets (org_id, token_hash, user_id, created_by, expires_at, self_service)
      values (${row.org_id}, ${tokenHash}, ${row.id}, null, now() + make_interval(mins => ${SELF_RESET_MINUTES}), true)`;

    return row;
  });

  if (!user) {
    return 'no-account';
  }

  const rendered = passwordResetEmail({ link: `${baseUrl}/reset/${token}`, minutes: SELF_RESET_MINUTES });

  await sendEmail(mail, {
    kind: 'password_reset',
    to: email,
    ...rendered,
    dedupeKey: `password-reset:${tokenHash}`,
    orgId: user.org_id,
  });

  return 'sent';
}
