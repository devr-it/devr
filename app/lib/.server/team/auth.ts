import { defaultOrgName } from './organizations';
import {
  hashPassword,
  hasUsablePassword,
  MIN_PASSWORD_LENGTH,
  randomToken,
  sha256Hex,
  verifyPassword,
} from './password';
import {
  audit,
  describeUserAgent,
  isThrottled,
  recentFailures,
  recordLoginAttempt,
  THROTTLE_WINDOW_MINUTES,
  type RequestMeta,
} from './security';
import { normalizeEmail, withSql, withSystem, type Sql, type TeamEnv } from './sql';
import { DEFAULT_ORG_ID } from './tenant';

export const SESSION_COOKIE = 'devr_team_session';

const SESSION_DAYS = 30;
const INVITE_DAYS = 7;

import { accountTakeoverRefusal, isAdminRole, isOwnerRole, type TeamRole } from '~/lib/team/roles';
import { signedInCookie, type SignedInReason } from '~/lib/team/signed-in-notice';

export type { TeamRole };

export interface TeamUser {
  id: string;
  email: string;
  name: string;
  role: TeamRole;

  /** The person's organization (docs/organizations.md); requests run scoped to it. */
  orgId?: string;

  /** The organization's name, shown in the account menu next to who is signed in. */
  orgName?: string | null;

  /** Signed up with an email address and has not confirmed it yet (Devr Cloud): may not build. */
  emailUnverified?: boolean;

  /** Changes whenever the member's photo changes (cache key for /api/account/photo); null without a photo. */
  photoVersion?: string | null;
}

/** Who an account action was for (for the emails that follow it). */
export interface NewAccount {
  id: string;
  email: string;
  name: string;

  /** The person's organization: emails about the account are queued there. */
  orgId?: string;
}

/* ---------- cookies ---------- */

/*
 * Over HTTPS the session cookie carries the __Host- prefix: browsers accept it only from this
 * exact address (Secure, Path=/, no Domain), so a published app on a neighbouring address
 * (<app>.dev.devr.it next to devr.it) can neither read it nor plant its own in its place.
 * Over HTTPS no other name is read. Plain-HTTP installs (localhost) cannot use the prefix.
 */
export const SECURE_SESSION_COOKIE = '__Host-devr_session';

export function isHttps(request: Request): boolean {
  const forwarded = request.headers.get('X-Forwarded-Proto');

  if (forwarded) {
    return forwarded.split(',')[0].trim() === 'https';
  }

  return new URL(request.url).protocol === 'https:';
}

const sessionCookieName = (request: Request) => (isHttps(request) ? SECURE_SESSION_COOKIE : SESSION_COOKIE);

export function readSessionToken(request: Request): string | undefined {
  const header = request.headers.get('Cookie') ?? '';

  const wanted = sessionCookieName(request);

  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');

    if (name === wanted) {
      return decodeURIComponent(rest.join('='));
    }
  }

  return undefined;
}

export function sessionCookie(request: Request, token: string): string {
  const parts = [
    `${sessionCookieName(request)}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_DAYS * 24 * 60 * 60}`,
  ];

  if (isHttps(request)) {
    parts.push('Secure');
  }

  return parts.join('; ');
}

/**
 * The headers of every way in: the session cookie, and a note so the next page says
 * which account and team is now active (app/lib/team/signed-in-notice.ts).
 */
export function signedInHeaders(request: Request, token: string, reason: SignedInReason = 'in'): Headers {
  const headers = new Headers();
  headers.append('Set-Cookie', sessionCookie(request, token));
  headers.append('Set-Cookie', signedInCookie(reason, isHttps(request)));

  return headers;
}

/** For /login and /signup opened while signed in: go on, and say which account that is. */
export function alreadySignedInHeaders(request: Request): HeadersInit {
  return { 'Set-Cookie': signedInCookie('already', isHttps(request)) };
}

export function clearSessionCookie(request: Request, name = sessionCookieName(request)): string {
  const parts = [`${name}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];

  if (isHttps(request) || name.startsWith('__Host-')) {
    parts.push('Secure');
  }

  return parts.join('; ');
}

/** Signing out clears the session cookie (both names: over HTTPS and over plain HTTP). */
export function clearSessionCookies(request: Request): Headers {
  const headers = new Headers();

  for (const name of new Set([sessionCookieName(request), SESSION_COOKIE])) {
    headers.append('Set-Cookie', clearSessionCookie(request, name));
  }

  return headers;
}

/* ---------- sessions ---------- */

export async function getUserForToken(sql: Sql, token: string | undefined): Promise<TeamUser | null> {
  if (!token) {
    return null;
  }

  const tokenHash = await sha256Hex(token);

  const rows = await sql<
    (TeamUser & {
      stale: boolean;
      photo_version: string | null;
      org_id: string;
      org_name: string | null;
      email_unverified: boolean;
    })[]
  >`
    select u.id, u.email, u.name, u.role, u.photo_updated_at::text as photo_version, u.org_id, u.email_unverified,
      o.name as org_name, s.last_seen_at < now() - interval '5 minutes' as stale
    from team_sessions s
    join team_users u on u.id = s.user_id
    left join organizations o on o.id = u.org_id
    where s.token_hash = ${tokenHash}
      and s.expires_at > now()
      and u.disabled = false`;

  const row = rows[0];

  if (!row) {
    return null;
  }

  // "Last active" for the sessions list, written at most every 5 minutes per session.
  if (row.stale) {
    await sql`update team_sessions set last_seen_at = now() where token_hash = ${tokenHash}`;
  }

  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    photoVersion: row.photo_version,
    orgId: row.org_id,
    orgName: row.org_name,
    emailUnverified: row.email_unverified,
  };
}

export async function getUserFromRequest(env: TeamEnv, request: Request): Promise<TeamUser | null> {
  const token = readSessionToken(request);

  if (!token) {
    return null;
  }

  // The session token is the only thing known yet: looked up across organizations.
  return withSystem(env, 'auth.session', (sql) => getUserForToken(sql, token));
}

export async function createSession(sql: Sql, userId: string, meta?: RequestMeta): Promise<string> {
  const token = randomToken();

  await sql`
    insert into team_sessions (org_id, token_hash, user_id, expires_at, ip, user_agent)
    select org_id, ${await sha256Hex(token)}, id, now() + make_interval(days => ${SESSION_DAYS}),
      ${meta?.ip ?? null}, ${meta?.userAgent ?? null}
    from team_users where id = ${userId}`;

  // Opportunistic cleanup keeps the table small without a scheduled job.
  await sql`delete from team_sessions where expires_at < now()`;

  return token;
}

export async function destroySession(env: TeamEnv, request: Request, meta?: RequestMeta): Promise<void> {
  const token = readSessionToken(request);

  if (!token) {
    return;
  }

  await withSql(env, async (sql) => {
    const [row] = await sql<{ user_id: string; email: string }[]>`
      delete from team_sessions s using team_users u
      where s.token_hash = ${await sha256Hex(token)} and u.id = s.user_id
      returning s.user_id, u.email`;

    if (row) {
      await audit(sql, { actorId: row.user_id, actorEmail: row.email, action: 'logout', ip: meta?.ip });
    }
  });
}

/* ---------- session management ---------- */

export interface SessionRow {
  id: string;
  created_at: string;
  last_seen_at: string;
  ip: string | null;
  device: string;
  current: boolean;
}

export async function listSessions(env: TeamEnv, user: TeamUser, request: Request): Promise<SessionRow[]> {
  const token = readSessionToken(request);
  const currentHash = token ? await sha256Hex(token) : '';

  return withSql(env, async (sql) => {
    const rows = await sql<
      {
        id: string;
        created_at: string;
        last_seen_at: string;
        ip: string | null;
        user_agent: string | null;
        current: boolean;
      }[]
    >`
      select id::text as id, created_at, last_seen_at, ip, user_agent, token_hash = ${currentHash} as current
      from team_sessions
      where user_id = ${user.id} and expires_at > now()
      order by (token_hash = ${currentHash}) desc, last_seen_at desc`;

    return rows.map(({ user_agent: userAgent, ...row }) => ({ ...row, device: describeUserAgent(userAgent) }));
  });
}

/** Signs out one of the caller's own sessions. */
export async function revokeSession(env: TeamEnv, user: TeamUser, sessionId: unknown, meta?: RequestMeta) {
  if (typeof sessionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(sessionId)) {
    return 'Unknown session.';
  }

  return withSql(env, async (sql) => {
    const deleted = await sql`delete from team_sessions where id = ${sessionId} and user_id = ${user.id} returning 1`;

    if (deleted.length === 0) {
      return 'Unknown session.';
    }

    await audit(sql, { actorId: user.id, actorEmail: user.email, action: 'session.revoke', ip: meta?.ip });

    return null;
  });
}

/** Signs out every session of the caller except the one making this request. */
export async function revokeOtherSessions(env: TeamEnv, user: TeamUser, request: Request, meta?: RequestMeta) {
  const token = readSessionToken(request);
  const currentHash = token ? await sha256Hex(token) : '';

  return withSql(env, async (sql) => {
    const deleted = await sql`
      delete from team_sessions where user_id = ${user.id} and token_hash <> ${currentHash} returning 1`;

    await audit(sql, {
      actorId: user.id,
      actorEmail: user.email,
      action: 'session.revoke_others',
      ip: meta?.ip,
      detail: { count: deleted.length },
    });

    return deleted.length;
  });
}

/**
 * Admin: sign someone out on every device without removing their access. Admins do
 * this to members; only the owner to an admin; nobody to the owner (accountTakeoverRefusal).
 */
export async function signOutMember(env: TeamEnv, admin: TeamUser, memberId: unknown, meta?: RequestMeta) {
  if (typeof memberId !== 'string' || !memberId) {
    return 'Unknown member.';
  }

  return withSql(env, async (sql) => {
    const [member] = await sql<{ email: string; role: TeamRole }[]>`
      select email, role from team_users where id = ${memberId}`;

    if (!member) {
      return 'Unknown member.';
    }

    const refusal = accountTakeoverRefusal(admin, { id: memberId, role: member.role });

    if (refusal) {
      return refusal;
    }

    await sql`delete from team_sessions where user_id = ${memberId}`;
    await audit(sql, {
      actorId: admin.id,
      actorEmail: admin.email,
      action: 'member.signout',
      target: member.email,
      ip: meta?.ip,
    });

    return null;
  });
}

/* ---------- login ---------- */

export async function login(
  env: TeamEnv,
  emailInput: unknown,
  password: unknown,
  meta: RequestMeta = { ip: 'unknown', userAgent: '' },
): Promise<{ ok: true; token: string } | { ok: false; error: string; throttled?: boolean }> {
  const email = normalizeEmail(emailInput).slice(0, 320);

  if (!email || typeof password !== 'string' || !password) {
    return { ok: false, error: 'Enter your email and password.' };
  }

  if (password.length > 256) {
    return { ok: false, error: 'Wrong email or password.' };
  }

  return withSystem(env, 'auth.login', async (sql) => {
    // Checked before hashing, so a flood of guesses costs the server almost nothing.
    if (isThrottled(await recentFailures(sql, email, meta.ip))) {
      await audit(sql, { actorEmail: email, action: 'login.throttled', ip: meta.ip });

      return {
        ok: false as const,
        throttled: true,
        error: `Too many sign-in attempts. Wait ${THROTTLE_WINDOW_MINUTES} minutes and try again, or ask your admin for a password reset link.`,
      };
    }

    const [user] = await sql<{ id: string; password_hash: string; disabled: boolean }[]>`
      select id, password_hash, disabled from team_users where email = ${email}`;

    /*
     * Hash even when the user is unknown, or has no password (joined with Google or GitHub), so
     * response time does not reveal which emails exist or how they sign in.
     */
    const stored = user && hasUsablePassword(user.password_hash) ? user.password_hash : null;

    const matches = await verifyPassword(
      password,
      stored ?? 'pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    );

    const valid = stored !== null && matches;

    if (!user || !valid || user.disabled) {
      await recordLoginAttempt(sql, email, meta.ip, false);
      await audit(sql, {
        actorId: user?.id ?? null,
        actorEmail: email,
        action: 'login.failure',
        ip: meta.ip,
        detail: user ? (user.disabled ? { reason: 'disabled' } : { reason: 'password' }) : { reason: 'unknown-email' },
      });

      return { ok: false as const, error: 'Wrong email or password.' };
    }

    await recordLoginAttempt(sql, email, meta.ip, true);
    await sql`update team_users set last_login_at = now() where id = ${user.id}`;
    await audit(sql, { actorId: user.id, actorEmail: email, action: 'login.success', ip: meta.ip });

    return { ok: true as const, token: await createSession(sql, user.id, meta) };
  });
}

export function validatePassword(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }

  if (password.length > 256) {
    return 'Password is too long.';
  }

  return null;
}

/* ---------- invites ---------- */

export interface InviteSummary {
  email: string;
  role: TeamRole;
  expires_at: string;
  created_at: string;
}

/** An invitation as the Team page lists it. */
export interface PendingInviteRow extends InviteSummary {
  /** The invited person told the team that this email already has an account in another team. */
  other_team: boolean;
}

/** An invitation as its link shows it. */
export interface InviteDetails extends InviteSummary {
  org_id: string;
  org_name: string | null;
}

export async function createInvite(
  env: TeamEnv,
  admin: TeamUser,
  emailInput: unknown,
  roleInput: unknown,
  meta?: RequestMeta,
): Promise<{ ok: true; token: string } | { ok: false; error: string }> {
  const email = normalizeEmail(emailInput);
  const role: TeamRole = roleInput === 'admin' ? 'admin' : 'member';

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: 'Enter a valid email address.' };
  }

  return withSql(env, async (sql) => {
    /*
     * Only this team's people are visible here (row-level security). An account in another team
     * is not mentioned: that would tell anyone who can invite which addresses use Devr. The
     * person finds out from the link, signed in (invitation page), and can tell the team.
     */
    const [existing] = await sql<{ disabled: boolean }[]>`select disabled from team_users where email = ${email}`;

    if (existing) {
      return {
        ok: false as const,
        error: existing.disabled
          ? 'That person was on your team before. Find them under Members and choose “Restore access”.'
          : 'That person is already on your team.',
      };
    }

    // A new invite replaces any older unused one for the same email.
    await sql`delete from team_invites where email = ${email} and used_at is null`;

    const token = randomToken();

    await sql`
      insert into team_invites (token_hash, email, role, created_by, expires_at)
      values (${await sha256Hex(token)}, ${email}, ${role}, ${admin.id}, now() + make_interval(days => ${INVITE_DAYS}))`;

    await audit(sql, {
      actorId: admin.id,
      actorEmail: admin.email,
      action: 'invite.create',
      target: email,
      ip: meta?.ip,
      detail: { role },
    });

    return { ok: true as const, token };
  });
}

export async function getInvite(env: TeamEnv, token: string): Promise<InviteDetails | null> {
  return withSystem(env, 'auth.invite', async (sql) => {
    const rows = await sql<InviteDetails[]>`
      select i.email, i.role, i.expires_at, i.created_at, i.org_id, o.name as org_name
      from team_invites i left join organizations o on o.id = i.org_id
      where i.token_hash = ${await sha256Hex(token)} and i.used_at is null and i.expires_at > now()`;

    return rows[0] ?? null;
  });
}

/**
 * An account belongs to one team, so someone who already has one elsewhere cannot accept
 * with the same email. They may let the team that invited them know, so it can invite
 * another address. Only the signed-in, confirmed owner of the invited address can say it,
 * and nothing about their account changes. Returns whether the note was left.
 */
export async function reportOtherTeam(env: TeamEnv, token: string, user: TeamUser): Promise<boolean> {
  return withSystem(env, 'auth.invite', async (sql) => {
    const noted = await sql`
      update team_invites i set other_team_at = now()
      from team_users u
      where i.token_hash = ${await sha256Hex(token)} and i.used_at is null and i.expires_at > now()
        and u.id = ${user.id} and u.email = i.email and u.org_id <> i.org_id
        and not u.disabled and not u.email_unverified
      returning 1`;

    return noted.length > 0;
  });
}

export async function acceptInvite(
  env: TeamEnv,
  token: string,
  nameInput: unknown,
  password: unknown,
  meta?: RequestMeta,
): Promise<{ ok: true; sessionToken: string; user: NewAccount } | { ok: false; error: string }> {
  const name = typeof nameInput === 'string' ? nameInput.trim().slice(0, 80) : '';

  if (!name) {
    return { ok: false, error: 'Enter your name.' };
  }

  const passwordError = validatePassword(password);

  if (passwordError) {
    return { ok: false, error: passwordError };
  }

  const passwordHash = await hashPassword(password as string);
  const tokenHash = await sha256Hex(token);

  // The invite names the organization the person joins.
  return withSystem(env, 'auth.invite', async (sql) => {
    const joined = await sql.begin(async (tx) => {
      const [invite] = await tx<{ email: string; role: TeamRole; org_id: string }[]>`
        select email, role, org_id from team_invites
        where token_hash = ${tokenHash} and used_at is null and expires_at > now()
        for update`;

      if (!invite) {
        return null;
      }

      const [user] = await tx<{ id: string }[]>`
        insert into team_users (org_id, email, name, password_hash, role)
        values (${invite.org_id}, ${invite.email}, ${name}, ${passwordHash}, ${invite.role})
        on conflict (email) do nothing
        returning id`;

      if (!user) {
        return null;
      }

      await tx`update team_invites set used_at = now(), used_by = ${user.id} where token_hash = ${tokenHash}`;

      return { id: user.id, email: invite.email, orgId: invite.org_id };
    });

    if (!joined) {
      return {
        ok: false as const,
        error:
          'We couldn’t create an account with this link. If you already use Devr with this email, sign in to see what to do. Otherwise, ask your team for a new link.',
      };
    }

    await audit(sql, { actorId: joined.id, actorEmail: joined.email, action: 'invite.accept', ip: meta?.ip });

    return {
      ok: true as const,
      sessionToken: await createSession(sql, joined.id, meta),
      user: { id: joined.id, email: joined.email, name, orgId: joined.orgId },
    };
  });
}

/* ---------- password reset links (admin-issued) ---------- */

const RESET_HOURS = 24;

export async function createPasswordReset(
  env: TeamEnv,
  admin: TeamUser,
  memberId: unknown,
  meta?: RequestMeta,
): Promise<{ ok: true; token: string; email: string } | { ok: false; error: string }> {
  if (typeof memberId !== 'string' || !memberId) {
    return { ok: false, error: 'Unknown member.' };
  }

  return withSql(env, async (sql) => {
    const [member] = await sql<{ email: string; disabled: boolean; role: TeamRole }[]>`
      select email, disabled, role from team_users where id = ${memberId}`;

    if (!member) {
      return { ok: false as const, error: 'Unknown member.' };
    }

    // A reset link hands over the account: admins make them for members, only the owner for admins.
    const refusal = accountTakeoverRefusal(admin, { id: memberId, role: member.role });

    if (refusal) {
      return { ok: false as const, error: refusal };
    }

    if (member.disabled) {
      return { ok: false as const, error: 'Restore their access first.' };
    }

    // Only the newest link works.
    await sql`delete from team_password_resets where user_id = ${memberId} and used_at is null`;

    const token = randomToken();

    await sql`
      insert into team_password_resets (token_hash, user_id, created_by, expires_at)
      values (${await sha256Hex(token)}, ${memberId}, ${admin.id}, now() + make_interval(hours => ${RESET_HOURS}))`;

    await audit(sql, {
      actorId: admin.id,
      actorEmail: admin.email,
      action: 'reset.create',
      target: member.email,
      ip: meta?.ip,
    });

    return { ok: true as const, token, email: member.email };
  });
}

export async function getPasswordReset(env: TeamEnv, token: string): Promise<{ email: string } | null> {
  return withSystem(env, 'auth.reset', async (sql) => {
    const rows = await sql<{ email: string }[]>`
      select u.email from team_password_resets r join team_users u on u.id = r.user_id
      where r.token_hash = ${await sha256Hex(token)} and r.used_at is null and r.expires_at > now()
        and u.disabled = false`;

    return rows[0] ?? null;
  });
}

export async function redeemPasswordReset(
  env: TeamEnv,
  token: string,
  password: unknown,
  meta?: RequestMeta,
): Promise<{ ok: true; sessionToken: string; user: NewAccount } | { ok: false; error: string }> {
  const passwordError = validatePassword(password);

  if (passwordError) {
    return { ok: false, error: passwordError };
  }

  const passwordHash = await hashPassword(password as string);
  const tokenHash = await sha256Hex(token);

  return withSystem(env, 'auth.reset', async (sql) => {
    const userId = await sql.begin(async (tx) => {
      const [reset] = await tx<{ user_id: string }[]>`
        select r.user_id from team_password_resets r join team_users u on u.id = r.user_id
        where r.token_hash = ${tokenHash} and r.used_at is null and r.expires_at > now() and u.disabled = false
        for update of r`;

      if (!reset) {
        return null;
      }

      await tx`update team_users set password_hash = ${passwordHash} where id = ${reset.user_id}`;
      await tx`update team_password_resets set used_at = now() where token_hash = ${tokenHash}`;

      // Every other open link for this person (admin-made or requested) stops working too.
      await tx`delete from team_password_resets where user_id = ${reset.user_id} and used_at is null`;

      // Anyone signed in with the old password is signed out.
      await tx`delete from team_sessions where user_id = ${reset.user_id}`;

      return reset.user_id;
    });

    if (!userId) {
      return {
        ok: false as const,
        error: 'This reset link is no longer valid. Request a new one from the sign-in page, or ask your admin.',
      };
    }

    const [user] = await sql<
      { email: string; name: string; org_id: string }[]
    >`select email, name, org_id from team_users where id = ${userId}`;

    // A fresh password also clears any sign-in lockout for that account.
    await sql`delete from team_login_attempts where email = ${user?.email ?? ''}`;
    await audit(sql, { actorId: userId, actorEmail: user?.email, action: 'reset.redeem', ip: meta?.ip });

    return {
      ok: true as const,
      sessionToken: await createSession(sql, userId, meta),
      user: { id: userId, email: user?.email ?? '', name: user?.name ?? '', orgId: user?.org_id },
    };
  });
}

/* ---------- team management (admin) ---------- */

export interface TeamMemberRow {
  id: string;
  email: string;
  name: string;
  role: TeamRole;
  disabled: boolean;
  created_at: string;
  last_login_at: string | null;
}

export async function listTeam(env: TeamEnv): Promise<{ members: TeamMemberRow[]; invites: PendingInviteRow[] }> {
  return withSql(env, async (sql) => {
    const members = await sql<TeamMemberRow[]>`
      select id, email, name, role, disabled, created_at, last_login_at
      from team_users order by disabled, created_at`;
    const invites = await sql<PendingInviteRow[]>`
      select email, role, expires_at, created_at, other_team_at is not null as other_team from team_invites
      where used_at is null and expires_at > now() order by created_at desc`;

    return { members: [...members], invites: [...invites] };
  });
}

export async function revokeInvite(env: TeamEnv, admin: TeamUser, emailInput: unknown, meta?: RequestMeta) {
  const email = normalizeEmail(emailInput);

  await withSql(env, async (sql) => {
    const deleted = await sql`delete from team_invites where email = ${email} and used_at is null returning 1`;

    if (deleted.length > 0) {
      await audit(sql, {
        actorId: admin.id,
        actorEmail: admin.email,
        action: 'invite.revoke',
        target: email,
        ip: meta?.ip,
      });
    }
  });
}

/** What updateMember changed: `disabled` or `role` is null when that part stayed the same. */
export interface MemberChange {
  member: NewAccount;
  disabled: boolean | null;
  role: TeamRole | null;
}

export async function updateMember(
  env: TeamEnv,
  admin: TeamUser,
  memberId: unknown,
  change: { disabled?: boolean; role?: TeamRole },
  meta?: RequestMeta,
  onChanged?: (changed: MemberChange) => void,
): Promise<string | null> {
  if (typeof memberId !== 'string' || !memberId) {
    return 'Unknown member.';
  }

  if (memberId === admin.id) {
    return 'You cannot change your own account here.';
  }

  return withSql(env, async (sql) => {
    return sql.begin(async (tx) => {
      const [target] = await tx<{ role: TeamRole; disabled: boolean; email: string; name: string }[]>`
        select role, disabled, email, name from team_users where id = ${memberId} for update`;

      if (!target) {
        return 'Unknown member.';
      }

      // The owner can only change by handing ownership over (transferOwnership).
      if (target.role === 'owner') {
        return 'This is the organization’s owner. The owner can hand ownership to someone else from their own Team page.';
      }

      // Otherwise an admin could demote another admin to member, then reset their password.
      if (isAdminRole(target.role) && !isOwnerRole(admin.role)) {
        return 'Only the owner can change an admin’s role or access.';
      }

      if (change.role === 'owner') {
        return 'Use “Make owner” to hand over ownership.';
      }

      const nextRole = change.role ?? target.role;
      const nextDisabled = change.disabled ?? target.disabled;

      // Never leave the team without an active admin.
      if (target.role === 'admin' && !target.disabled && (nextRole !== 'admin' || nextDisabled)) {
        const [{ count }] = await tx<{ count: number }[]>`
          select count(*)::int as count from team_users where role in ('owner', 'admin') and disabled = false`;

        if (count <= 1) {
          return 'The team needs at least one active admin.';
        }
      }

      await tx`update team_users set role = ${nextRole}, disabled = ${nextDisabled} where id = ${memberId}`;

      if (nextDisabled) {
        await tx`delete from team_sessions where user_id = ${memberId}`;
      }

      const base = { actorId: admin.id, actorEmail: admin.email, target: target.email, ip: meta?.ip };

      if (nextDisabled !== target.disabled) {
        await audit(tx as unknown as Sql, { ...base, action: nextDisabled ? 'member.disable' : 'member.enable' });
      }

      if (nextRole !== target.role) {
        await audit(tx as unknown as Sql, {
          ...base,
          action: 'member.role',
          detail: { from: target.role, to: nextRole },
        });
      }

      onChanged?.({
        member: { id: memberId, email: target.email, name: target.name },
        disabled: nextDisabled !== target.disabled ? nextDisabled : null,
        role: nextRole !== target.role ? nextRole : null,
      });

      return null;
    });
  });
}

/** How long after confirming with Google / GitHub an owner can hand over. */
export const HANDOVER_CONFIRM_MINUTES = 10;

/** How the owner proves it is them: their password, or (with no password) the session they confirmed. */
export interface HandoverProof {
  password?: unknown;

  /** This browser's session token; it counts once, after confirmIdentity (oauth-signin.ts). */
  sessionToken?: string;
}

/*
 * The owner hands the organization to another active person, who becomes owner; the
 * previous owner stays on as an admin. Only the current owner can do this, and they
 * must confirm it is them: with their password, or, when they only sign in with Google
 * or GitHub, by having just signed in there again in this session. That confirmation
 * lasts HANDOVER_CONFIRM_MINUTES and is used up by the handover.
 *
 * Everything is checked again under lock in one transaction, the owner's row first, so
 * two handovers at once leave exactly one new owner.
 */
export async function transferOwnership(
  env: TeamEnv,
  owner: TeamUser,
  memberId: unknown,
  proof: HandoverProof,
  meta?: RequestMeta,
): Promise<string | null> {
  const ownerOnly = 'Only the organization’s owner can hand over ownership.';

  if (owner.role !== 'owner') {
    return ownerOnly;
  }

  if (typeof memberId !== 'string' || !/^[0-9a-f-]{36}$/i.test(memberId) || memberId === owner.id) {
    return 'Choose someone else.';
  }

  const tokenHash = proof.sessionToken ? await sha256Hex(proof.sessionToken) : '';

  return withSql(env, (sql) =>
    sql.begin(async (tx) => {
      const [me] = await tx<{ role: TeamRole; disabled: boolean; password_hash: string }[]>`
        select role, disabled, password_hash from team_users where id = ${owner.id} for update`;

      if (!me || me.disabled || me.role !== 'owner') {
        return ownerOnly;
      }

      const withPassword = hasUsablePassword(me.password_hash);

      if (withPassword) {
        if (typeof proof.password !== 'string' || !proof.password) {
          return 'Enter your password to confirm.';
        }

        if (proof.password.length > 256 || !(await verifyPassword(proof.password, me.password_hash))) {
          return 'That password isn’t right.';
        }
      }

      const [target] = await tx<{ email: string; disabled: boolean }[]>`
        select email, disabled from team_users where id = ${memberId} for update`;

      if (!target || target.disabled) {
        return 'That person doesn’t have access. Choose an active member.';
      }

      if (!withPassword) {
        const confirmed = await tx`
          update team_sessions set identity_confirmed_at = null
          where token_hash = ${tokenHash} and user_id = ${owner.id} and expires_at > now()
            and identity_confirmed_at > now() - make_interval(mins => ${HANDOVER_CONFIRM_MINUTES})
          returning 1`;

        if (confirmed.length === 0) {
          return 'Confirm it’s you first: choose the new owner, then continue with Google or GitHub.';
        }
      }

      await tx`update team_users set role = 'admin' where id = ${owner.id}`;
      await tx`update team_users set role = 'owner' where id = ${memberId}`;
      await audit(tx as unknown as Sql, {
        actorId: owner.id,
        actorEmail: owner.email,
        action: 'owner.transfer',
        target: target.email,
        ip: meta?.ip,
      });

      return null;
    }),
  );
}

export async function changeOwnPassword(
  env: TeamEnv,
  user: TeamUser,
  currentPassword: unknown,
  nextPassword: unknown,
  request?: Request,
  meta?: RequestMeta,
): Promise<string | null> {
  const passwordError = validatePassword(nextPassword);

  if (passwordError) {
    return passwordError;
  }

  if (typeof currentPassword !== 'string') {
    return 'Enter your current password.';
  }

  return withSql(env, async (sql) => {
    const [row] = await sql<{ password_hash: string }[]>`select password_hash from team_users where id = ${user.id}`;

    if (!row || !(await verifyPassword(currentPassword, row.password_hash))) {
      return 'Current password is wrong.';
    }

    await sql`update team_users set password_hash = ${await hashPassword(nextPassword as string)} where id = ${user.id}`;

    // Anyone else signed in with the old password is signed out; this browser stays signed in.
    const token = request ? readSessionToken(request) : undefined;
    const currentHash = token ? await sha256Hex(token) : '';

    await sql`delete from team_sessions where user_id = ${user.id} and token_hash <> ${currentHash}`;
    await audit(sql, { actorId: user.id, actorEmail: user.email, action: 'password.change', ip: meta?.ip });

    return null;
  });
}

/* ---------- first-run setup ---------- */

/** Advisory lock id that serializes first-admin creation across requests and server instances. */
const FIRST_ADMIN_LOCK = 727002;

export type FirstAdminResult =
  { ok: true; sessionToken: string; user: NewAccount } | { ok: false; error: string; closed?: boolean };

/*
 * The first admin, created from the setup page. Works only while the workspace
 * has no admin at all: the check and the insert run in one transaction under an
 * advisory lock, so two people submitting at once can never both become admin.
 * Optional SETUP_CODE (env) must match when set, for servers that are public
 * before setup is finished.
 */
export async function createFirstAdmin(
  env: TeamEnv,
  input: { name: unknown; email: unknown; password: unknown; setupCode?: unknown },
  meta?: RequestMeta,
): Promise<FirstAdminResult> {
  const expectedCode = typeof env.SETUP_CODE === 'string' ? env.SETUP_CODE.trim() : '';

  if (expectedCode && (typeof input.setupCode !== 'string' || input.setupCode.trim() !== expectedCode)) {
    return { ok: false, error: 'That setup code isn’t right. It’s the SETUP_CODE value on your server.' };
  }

  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 80) : '';
  const email = normalizeEmail(input.email).slice(0, 320);

  if (!name) {
    return { ok: false, error: 'Enter your name.' };
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: 'Enter a valid email address.' };
  }

  const passwordError = validatePassword(input.password);

  if (passwordError) {
    return { ok: false, error: passwordError };
  }

  const passwordHash = await hashPassword(input.password as string);

  // Before anyone exists there is no organization to scope to; the first owner owns 'default'.
  return withSystem(env, 'auth.setup', async (sql) => {
    const created = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(${FIRST_ADMIN_LOCK})`;

      const [{ exists }] = await tx<{ exists: boolean }[]>`
        select exists (select 1 from team_users where role in ('owner', 'admin')) as exists`;

      if (exists) {
        return 'closed' as const;
      }

      const [user] = await tx<{ id: string }[]>`
        insert into team_users (org_id, email, name, password_hash, role)
        values (${DEFAULT_ORG_ID}, ${email}, ${name}, ${passwordHash}, 'owner')
        on conflict (email) do nothing
        returning id`;

      if (user) {
        await tx`
          update organizations set owner_id = ${user.id}, name = ${defaultOrgName(name, email)}
          where id = ${DEFAULT_ORG_ID}`;
      }

      return user ? user.id : ('taken' as const);
    });

    if (created === 'closed') {
      return { ok: false as const, closed: true, error: 'This workspace already has an admin. Sign in instead.' };
    }

    if (created === 'taken') {
      return { ok: false as const, error: 'That email already has an account. Use a different one.' };
    }

    await audit(sql, { actorId: created, actorEmail: email, action: 'setup.admin', ip: meta?.ip });
    await sql`update team_users set last_login_at = now() where id = ${created}`;

    return {
      ok: true as const,
      sessionToken: await createSession(sql, created, meta),
      user: { id: created, email, name, orgId: DEFAULT_ORG_ID },
    };
  });
}
