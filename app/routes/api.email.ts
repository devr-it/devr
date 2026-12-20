import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { emailBaseUrl, emailStatus, mailContext, sendEmail } from '~/lib/.server/email';
import { recentOutbox } from '~/lib/.server/email/outbox';
import { EMAIL_CATEGORIES, getPreferences, savePreferences } from '~/lib/.server/email/preferences';
import { testEmail } from '~/lib/.server/email/templates';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { editionName } from '~/lib/edition';
import { isAdminRole } from '~/lib/team/roles';

/*
 * Settings → Account → Email.
 *   GET   your email preferences; admins also get how email is sent and the last 20 emails (addresses masked)
 *   POST  { intent: 'preferences', <kind>?: boolean }     change your optional email (product, and the Cloud code's)
 *   POST  { intent: 'test' }                              admins: send a test email to yourself
 */

const noStore = { 'Cache-Control': 'no-store' };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: noStore });

/** Test emails one admin may send in 10 minutes. */
const TESTS_PER_WINDOW = 5;

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return json({ error: 'Sign in required' }, 401);
  }

  // Devr Cloud sends email from the platform: how it is sent is Devr's to manage, not the customer's.
  const admin = isAdminRole(user.role) && editionName(env) !== 'cloud';

  const { preferences, recent } = await withSql(env, async (sql) => ({
    preferences: await getPreferences(sql, user.id),
    recent: admin ? await recentOutbox(sql, 20) : null,
  }));

  return json({
    preferences,

    // The optional kinds this server sends (some exist only on a server running as Devr Cloud).
    categories: EMAIL_CATEGORIES.filter((category) => !category.cloudOnly || editionName(env) === 'cloud').map(
      ({ id, label, description }) => ({ id, label, description }),
    ),
    admin: admin
      ? { status: emailStatus(env as Record<string, unknown>), recent, baseUrl: emailBaseUrl(env, request) }
      : null,
  });
}

export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return json({ error: 'Sign in required' }, 401);
  }

  if (request.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

  if (body.intent === 'preferences') {
    const preferences = await withSql(env, (sql) =>
      savePreferences(
        sql,
        user.id,
        Object.fromEntries(
          EMAIL_CATEGORIES.filter(({ id }) => typeof body[id] === 'boolean').map(({ id }) => [id, body[id] as boolean]),
        ),
      ),
    );

    return json({ preferences });
  }

  if (body.intent === 'test') {
    if (!isAdminRole(user.role) || editionName(env) === 'cloud') {
      return json({ error: 'Only admins can send a test email.' }, 403);
    }

    const status = emailStatus(env as Record<string, unknown>);

    if (!status.configured) {
      return json(
        { error: 'Email isn’t set up on this server yet. Set SMTP_USER and SMTP_PASSWORD (see .env.example).' },
        400,
      );
    }

    const recentTests = await withSql(env, async (sql) => {
      const [row] = await sql<{ count: number }[]>`
        select count(*)::int as count from email_outbox
        where kind = 'test' and to_address = ${user.email.toLowerCase()} and created_at > now() - interval '10 minutes'`;
      return row?.count ?? 0;
    });

    if (recentTests >= TESTS_PER_WINDOW) {
      return json({ error: 'You’ve sent several test emails just now. Wait a few minutes and try again.' }, 429);
    }

    // Delivered while you wait, so the answer says whether it worked.
    const mail = { ...mailContext(context), waitUntil: undefined };

    const result = await sendEmail(mail, {
      kind: 'test',
      to: user.email,
      ...testEmail({
        name: user.name,
        transport: status.label,
        from: status.from,
        studioUrl: emailBaseUrl(env, request),
      }),
      dedupeKey: `test:${user.id}:${Date.now()}`,
    });

    if (result.status === 'sent') {
      return json({ ok: true, message: `Test email sent to ${user.email}.` });
    }

    const lastError = await withSql(env, async (sql) => {
      const [row] = result.id
        ? await sql<{ last_error: string | null }[]>`select last_error from email_outbox where id = ${result.id}`
        : [];
      return row?.last_error ?? null;
    });

    return json(
      {
        error:
          `The test email didn’t go out${lastError ? `: ${lastError}` : '.'}` +
          (result.status === 'retry' ? ' Devr will try again in a few minutes.' : ''),
      },
      502,
    );
  }

  return json({ error: 'Unknown action.' }, 400);
}
