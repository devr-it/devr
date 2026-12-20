import type { Sql } from './sql';

/*
 * Devr Cloud signup limits, per IP address (and per email for the email form).
 * Every attempt counts, whether it creates an account or not, so the form can't
 * be used to sweep for which addresses have accounts. Attempts are kept in
 * team_reset_requests (a global, system-only table) under "signup:<email>", so
 * they never mix with password reset counts per email; old rows are pruned
 * there after a day. Call on the system path ('auth.signup').
 */

export const SIGNUP_LIMITS = { perIp: 5, perEmail: 3, windowMinutes: 60 } as const;

const MARK = 'signup:';

/** Records one signup attempt and says whether it is within the limits. */
export async function allowSignupAttempt(sql: Sql, ip: string, email: string): Promise<boolean> {
  const key = `${MARK}${email}`.slice(0, 330);

  const [counts] = await sql<{ ip: number; email: number }[]>`
    select
      count(*) filter (where ip = ${ip})::int as ip,
      count(*) filter (where email = ${key})::int as email
    from team_reset_requests
    where requested_at > now() - make_interval(mins => ${SIGNUP_LIMITS.windowMinutes})
      and email like 'signup:%'
      and (ip = ${ip} or email = ${key})`;

  if ((counts?.ip ?? 0) >= SIGNUP_LIMITS.perIp || (counts?.email ?? 0) >= SIGNUP_LIMITS.perEmail) {
    return false;
  }

  await sql`insert into team_reset_requests (email, ip) values (${key}, ${ip})`;

  return true;
}

export const SIGNUP_LIMITED_MESSAGE = 'Too many sign-ups from this network. Wait an hour and try again.';
