import type { Sql } from './sql';
import type { AuditAction } from '~/lib/team/audit';

/*
 * Request metadata, sign-in throttling and the audit log for team mode.
 */

export interface RequestMeta {
  ip: string;
  userAgent: string;
}

/*
 * Railway's edge sets X-Real-IP / X-Forwarded-For. A client can add its own
 * X-Forwarded-For entries, so the IP is only used for throttling and display,
 * never for access decisions, and per-email limits back it up.
 */
export function clientIp(request: Request): string {
  const realIp = request.headers.get('X-Real-IP')?.trim();

  if (realIp) {
    return realIp.slice(0, 64);
  }

  const forwarded = request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim();

  return (forwarded || request.headers.get('CF-Connecting-IP') || 'unknown').slice(0, 64);
}

export function requestMeta(request: Request): RequestMeta {
  return { ip: clientIp(request), userAgent: (request.headers.get('User-Agent') ?? '').slice(0, 300) };
}

/** "Chrome on macOS" from a User-Agent string, for the sessions list. */
export function describeUserAgent(userAgent: string | null | undefined): string {
  const ua = userAgent ?? '';

  if (!ua) {
    return 'Unknown device';
  }

  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : /curl\//i.test(ua)
              ? 'curl'
              : 'Browser';

  const os = /iPhone|iPad|iPod/.test(ua)
    ? 'iOS'
    : /Android/.test(ua)
      ? 'Android'
      : /Mac OS X|Macintosh/.test(ua)
        ? 'macOS'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';

  return os ? `${browser} on ${os}` : browser;
}

/* ---------- sign-in throttling ---------- */

export const THROTTLE_WINDOW_MINUTES = 15;

/*
 * Limits per 15 minutes of failed sign-ins:
 * - same email from the same IP: 5 (a person mistyping gets 5 tries),
 * - any email from one IP: 30 (one machine guessing many accounts),
 * - one email from any IP: 50 (distributed guessing; high enough that a
 *   stranger cannot casually lock a colleague out).
 */
export const THROTTLE_LIMITS = { pair: 5, ip: 30, email: 50 } as const;

export interface FailureCounts {
  pair: number;
  ip: number;
  email: number;
}

export function isThrottled(counts: FailureCounts): boolean {
  return (
    counts.pair >= THROTTLE_LIMITS.pair || counts.ip >= THROTTLE_LIMITS.ip || counts.email >= THROTTLE_LIMITS.email
  );
}

export async function recentFailures(sql: Sql, email: string, ip: string): Promise<FailureCounts> {
  const [row] = await sql<FailureCounts[]>`
    select
      count(*) filter (where email = ${email} and ip = ${ip})::int as pair,
      count(*) filter (where ip = ${ip})::int as ip,
      count(*) filter (where email = ${email})::int as email
    from team_login_attempts
    where success = false
      and attempted_at > now() - make_interval(mins => ${THROTTLE_WINDOW_MINUTES})
      and (email = ${email} or ip = ${ip})`;

  return row ?? { pair: 0, ip: 0, email: 0 };
}

export async function recordLoginAttempt(sql: Sql, email: string, ip: string, success: boolean): Promise<void> {
  if (success) {
    // A successful sign-in clears this person's recent mistakes from this machine.
    await sql`delete from team_login_attempts where email = ${email} and ip = ${ip} and success = false`;
  } else {
    await sql`insert into team_login_attempts (email, ip, success) values (${email}, ${ip}, false)`;
  }

  await sql`delete from team_login_attempts where attempted_at < now() - interval '1 day'`;
}

/* ---------- audit log ---------- */

export type { AuditAction };

export interface AuditEntry {
  actorId?: string | null;
  actorEmail?: string | null;
  action: AuditAction;
  target?: string | null;
  ip?: string | null;
  detail?: Record<string, unknown> | null;

  /** The organization the entry belongs to; by default the connection's, else the actor's (system path). */
  orgId?: string | null;
}

/**
 * Audit writes never break the action they describe. An entry with no
 * organization (a failed sign-in for an unknown email) is not kept: every
 * organization's log shows only its own people.
 */
export async function audit(sql: Sql, entry: AuditEntry): Promise<void> {
  try {
    await sql`
      insert into team_audit (org_id, actor_id, actor_email, action, target, ip, detail)
      select org, ${entry.actorId ?? null}, ${entry.actorEmail ?? null}, ${entry.action}, ${entry.target ?? null},
        ${entry.ip ?? null}, ${entry.detail ? sql.json(entry.detail as never) : null}
      from (
        select coalesce(
          ${entry.orgId ?? null}::text,
          nullif(current_setting('devr.org_id', true), ''),
          (select org_id from team_users where id = ${entry.actorId ?? null}::uuid)
        ) as org
      ) scope
      where org is not null`;
  } catch (error) {
    console.error('Audit write failed', entry.action, error);
  }
}

export interface AuditRow {
  id: string;
  at: string;
  actor_email: string | null;
  actor_name: string | null;
  action: AuditAction;
  target: string | null;
  ip: string | null;
}

export async function listAudit(sql: Sql, limit = 100): Promise<AuditRow[]> {
  const rows = await sql<AuditRow[]>`
    select a.id::text as id, a.at, a.actor_email, u.name as actor_name, a.action, a.target, a.ip
    from team_audit a left join team_users u on u.id = a.actor_id
    order by a.at desc
    limit ${Math.min(Math.max(limit, 1), 500)}`;

  return [...rows];
}
