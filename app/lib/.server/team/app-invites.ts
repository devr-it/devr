import { loadApp, loadConfig } from './app-admin';
import { AppError, type AppEnv } from './apps';
import type { TeamUser } from './auth';
import { randomToken, sha256Hex } from './password';
import { audit, type RequestMeta } from './security';
import type { Sql } from './sql';
import { getProjectAccess } from './store';
import { emailBaseUrl, sendEmail, type MailContext } from '~/lib/.server/email';
import { appInviteEmail } from '~/lib/.server/email/templates';
import {
  INVITE_DAYS,
  INVITES_PER_APP_PER_DAY,
  INVITES_PER_HOUR,
  inviteLink,
  inviteStatus,
  RESEND_COOLDOWN_SECONDS,
  type AppInvite,
} from '~/lib/team/app-invites';

/*
 * Apps → People: invite real people to a published app by email. Only the
 * project owner (or a workspace admin) can invite. When the server can send
 * email (SMTP, or Resend as a fallback) the link goes out through Devr's
 * mailer; otherwise Devr shows the link to copy and send.
 */

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ID = /^[0-9a-f-]{36}$/i;

export interface InviteOptions {
  /** Where this app lives on this environment (appUrl), or null when no app host is set. */
  appAddress: string | null;

  /** Devr's mailer for this request; null or unconfigured shows the link to copy instead. */
  mail?: MailContext | null;
  meta?: RequestMeta;

  /** Devr Cloud: the platform runs publishing, so nobody is asked to set an address. */
  cloud?: boolean;
}

export interface InviteResult {
  notice: string;

  /** Set when the email was not sent: the link to copy and pass on. */
  link?: string;
  linkFor?: string;
}

interface InviteRow {
  id: string;
  email: string;
  role: string;
  invited_by_name: string;
  emailed: boolean;
  sent_at: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
}

async function canInvite(sql: Sql, user: TeamUser, projectId: string) {
  return (await getProjectAccess(sql, user, projectId)) === 'owner';
}

/** Open invites (waiting or expired) for one app and environment, newest first. */
export async function getInvites(
  sql: Sql,
  user: TeamUser,
  slug: unknown,
  envInput: unknown,
): Promise<{ canInvite: boolean; invites: AppInvite[] }> {
  const env: AppEnv = envInput === 'prod' ? 'prod' : 'dev';
  const app = await loadApp(sql, slug);

  const rows = await sql<InviteRow[]>`
    select id, email, role, invited_by_name, emailed, sent_at, expires_at, accepted_at, revoked_at
    from app_invites
    where app_id = ${app.id} and env = ${env} and accepted_at is null and revoked_at is null
    order by sent_at desc limit 100`.catch(() => []);

  return {
    canInvite: await canInvite(sql, user, app.project_id),
    invites: rows.map((row) => ({
      id: row.id,
      email: row.email,
      role: row.role,
      status: inviteStatus(row),
      invitedBy: row.invited_by_name,
      emailed: row.emailed,
      sentAt: new Date(row.sent_at).toISOString(),
      expiresAt: new Date(row.expires_at).toISOString(),
      acceptedAt: row.accepted_at ? new Date(row.accepted_at).toISOString() : null,
    })),
  };
}

async function checkRate(sql: Sql, user: TeamUser, appId: string) {
  const [{ count: mine }] = await sql<{ count: number }[]>`
    select count(*)::int as count from team_audit
    where actor_id = ${user.id} and action = 'app.invite' and at > now() - interval '1 hour'`;

  if (mine >= INVITES_PER_HOUR) {
    throw new AppError('You’ve sent a lot of invites in the last hour. Wait a little and try again.', 429);
  }

  const [{ count: app }] = await sql<{ count: number }[]>`
    select count(*)::int as count from app_invites where app_id = ${appId} and sent_at > now() - interval '1 day'`;

  if (app >= INVITES_PER_APP_PER_DAY) {
    throw new AppError('This app has had a lot of invites today. Try again tomorrow.', 429);
  }
}

export async function runInviteAction(
  sql: Sql,
  user: TeamUser,
  slug: unknown,
  envInput: unknown,
  form: Record<string, unknown>,
  options: InviteOptions,
): Promise<InviteResult> {
  const env: AppEnv = envInput === 'prod' ? 'prod' : 'dev';
  const app = await loadApp(sql, slug);
  const appName = app.description || app.name;
  const where = env === 'dev' ? 'Dev' : 'Prod';

  if (!(await canInvite(sql, user, app.project_id))) {
    throw new AppError('Only the project owner or an admin can invite people to this app.', 403);
  }

  const record = (action: 'app.invite' | 'app.invite_revoke', detail: string) =>
    audit(sql, {
      actorId: user.id,
      actorEmail: user.email,
      action,
      target: `${app.slug} ${env}: ${detail}`,
      ip: options.meta?.ip,
    });

  /** New token, renewed expiry, email (or link). */
  const deliver = async (email: string, role: string, inviteId: string | null): Promise<InviteResult> => {
    if (!options.appAddress) {
      throw new AppError(
        options.cloud
          ? 'Invites can’t be sent right now. Try again later.'
          : 'Invites need the address where apps are published. Ask an admin to set APP_HOST_DOMAIN or APP_HOST_URL.',
        400,
      );
    }

    await checkRate(sql, user, app.id);

    const token = randomToken();
    const tokenHash = await sha256Hex(token);
    const link = inviteLink(options.appAddress, token);
    const expires = `${INVITE_DAYS} days`;

    let id = inviteId;

    if (id) {
      await sql`
        update app_invites set token_hash = ${tokenHash}, role = ${role}, expires_at = now() + ${expires}::interval,
          sent_at = now(), send_count = send_count + 1, emailed = false, invited_by = ${user.id},
          invited_by_name = ${user.name || user.email}, app_name = ${appName}
        where id = ${id}`;
    } else {
      const [row] = await sql<{ id: string }[]>`
        insert into app_invites (app_id, env, email, role, app_name, token_hash, invited_by, invited_by_name, expires_at)
        values (${app.id}, ${env}, ${email}, ${role}, ${appName}, ${tokenHash}, ${user.id}, ${user.name || user.email},
          now() + ${expires}::interval)
        returning id`;
      id = row.id;
    }

    await record('app.invite', `${inviteId ? 'sent the invite again to' : 'invited'} ${email} (${role})`);

    const sent = options.mail
      ? await sendEmail(options.mail, {
          kind: 'app_invite',
          to: email,
          ...appInviteEmail({
            appName,
            inviterName: user.name || user.email,
            role,
            link,
            expiresDays: INVITE_DAYS,
            studioUrl: emailBaseUrl(options.mail.env as Record<string, unknown>),
          }),
          dedupeKey: `app-invite:${tokenHash}`,
        })
      : { status: 'not_configured' as const };

    if (sent.status === 'not_configured') {
      return {
        notice: `Invite ready for ${email}. Copy the link and send it to them.`,
        link,
        linkFor: email,
      };
    }

    if (sent.status !== 'queued' && sent.status !== 'sent' && sent.status !== 'retry') {
      return {
        notice: `The email could not be sent. Copy the link and send it to ${email} yourself.`,
        link,
        linkFor: email,
      };
    }

    await sql`update app_invites set emailed = true where id = ${id}`;

    return { notice: `Invite emailed to ${email}.` };
  };

  const id = typeof form.id === 'string' && ID.test(form.id) ? form.id : null;

  switch (form.intent) {
    case 'invite': {
      const email = String(form.email ?? '')
        .trim()
        .toLowerCase();

      const role = String(form.role ?? '');
      const config = await loadConfig(sql, app.id, env);

      if (!config) {
        throw new AppError(`${where} has no sign-in yet, so there is nothing to invite people to.`);
      }

      if (!EMAIL.test(email) || email.length > 254) {
        throw new AppError('Enter a valid email address.');
      }

      if (!config.roles.includes(role)) {
        throw new AppError('Pick one of the app’s roles.');
      }

      const [existing] = await sql<{ disabled: boolean }[]>`
        select disabled from app_users where app_id = ${app.id} and env = ${env} and email = ${email}`;

      if (existing && !existing.disabled) {
        throw new AppError(`${email} already uses this app. Change their role in the list below.`);
      }

      const [open] = await sql<{ id: string }[]>`
        select id from app_invites
        where app_id = ${app.id} and env = ${env} and email = ${email} and accepted_at is null and revoked_at is null
        order by sent_at desc limit 1`;

      return deliver(email, role, open?.id ?? null);
    }
    case 'resend-invite': {
      const [row] = id
        ? await sql<(InviteRow & { wait: number })[]>`
            select id, email, role, accepted_at, revoked_at, expires_at,
              ceil(extract(epoch from (sent_at + ${`${RESEND_COOLDOWN_SECONDS} seconds`}::interval - now())))::int as wait
            from app_invites where id = ${id} and app_id = ${app.id} and env = ${env}`
        : [];

      if (!row || row.accepted_at || row.revoked_at) {
        throw new AppError('This invite is no longer open. Invite them again.', 404);
      }

      if (row.wait > 0) {
        throw new AppError(`You just sent this one. Try again in ${row.wait} seconds.`, 429);
      }

      return deliver(row.email, row.role, row.id);
    }
    case 'revoke-invite': {
      const [row] = id
        ? await sql<{ email: string }[]>`
            update app_invites set revoked_at = now()
            where id = ${id} and app_id = ${app.id} and env = ${env} and accepted_at is null and revoked_at is null
            returning email`
        : [];

      if (!row) {
        return { notice: 'That invite was already used or cancelled.' };
      }

      await record('app.invite_revoke', `cancelled the invite for ${row.email}`);

      return { notice: `Cancelled the invite for ${row.email}. Their link no longer works.` };
    }
    default:
      throw new AppError('Unknown action.');
  }
}

export const INVITE_INTENTS = new Set(['invite', 'resend-invite', 'revoke-invite']);
