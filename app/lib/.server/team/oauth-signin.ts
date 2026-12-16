import { createSession, type NewAccount, type TeamUser } from './auth';
import { configuredProviders, type ProviderIdentity } from './oauth';
import { hasUsablePassword, sha256Hex, unusablePasswordHash } from './password';
import { audit, isThrottled, recentFailures, recordLoginAttempt, type RequestMeta } from './security';
import { withSql, type Sql, type TeamEnv } from './sql';
import {
  canDisconnect,
  decideSignIn,
  isOAuthProvider,
  OAUTH_PROVIDER_LABELS,
  type KnownPerson,
  type LinkedIdentity,
  type PendingInvite,
  type RefusalReason,
  type SignInMethods,
} from '~/lib/team/oauth';

/*
 * The database half of "Continue with Google / GitHub": who the provider
 * account belongs to (team_identities), the rules in decideSignIn
 * (app/lib/team/oauth.ts), and the sign-in, the invitation it accepts, or the
 * refusal. Callback attempts count toward the same sign-in throttle as
 * passwords (team_login_attempts).
 */

/** The key the flow cookie is signed with: the server's random signing key, kept in the database. */
export async function flowSecret(sql: Sql): Promise<string> {
  const [row] = await sql<{ signing_key: string }[]>`select signing_key from email_settings where id = 1`;

  if (!row?.signing_key) {
    throw new Error('Signing key missing');
  }

  return row.signing_key;
}

/** Failures with no email yet (a bad state, a provider error) are counted under this name. */
export const OAUTH_ATTEMPT_KEY = 'oauth';

export async function oauthThrottled(sql: Sql, ip: string, email = OAUTH_ATTEMPT_KEY): Promise<boolean> {
  return isThrottled(await recentFailures(sql, email, ip));
}

export async function recordOAuthFailure(sql: Sql, ip: string, email = OAUTH_ATTEMPT_KEY): Promise<void> {
  await recordLoginAttempt(sql, email, ip, false);
}

export type OAuthSignInResult =
  | { ok: true; sessionToken: string; joined: NewAccount | null }
  | { ok: false; reason: RefusalReason | 'throttled'; error: string };

const fallbackName = (identity: ProviderIdentity) => identity.name || identity.email.split('@')[0].slice(0, 80);

export async function completeOAuthSignIn(
  env: TeamEnv,
  identity: ProviderIdentity,
  inviteToken: string | null,
  meta: RequestMeta,
): Promise<OAuthSignInResult> {
  const inviteHash = inviteToken ? await sha256Hex(inviteToken) : null;
  const detail = { provider: identity.provider };

  return withSql(env, async (sql) => {
    if (await oauthThrottled(sql, meta.ip, identity.email)) {
      await audit(sql, { actorEmail: identity.email, action: 'login.throttled', ip: meta.ip, detail });

      return {
        ok: false as const,
        reason: 'throttled' as const,
        error: 'Too many sign-in attempts. Wait 15 minutes and try again.',
      };
    }

    const [linked] = await sql<KnownPerson[]>`
      select u.id, u.email, u.disabled from team_identities i join team_users u on u.id = i.user_id
      where i.provider = ${identity.provider} and i.subject = ${identity.subject}`;
    const [byEmail] = await sql<KnownPerson[]>`
      select id, email, disabled from team_users where email = ${identity.email}`;
    const [inviteForEmail] = await sql<PendingInvite[]>`
      select email, role from team_invites
      where email = ${identity.email} and used_at is null and expires_at > now()
      order by created_at desc limit 1`;
    const [inviteFromLink] = inviteHash
      ? await sql<PendingInvite[]>`
          select email, role from team_invites
          where token_hash = ${inviteHash} and used_at is null and expires_at > now()`
      : [];

    const decision = decideSignIn({
      email: identity.email,
      linked: linked ?? null,
      byEmail: byEmail ?? null,
      inviteForEmail: inviteForEmail ?? null,
      inviteFromLink: inviteHash ? (inviteFromLink ?? null) : undefined,
    });

    if (decision.kind === 'refuse') {
      await recordOAuthFailure(sql, meta.ip, identity.email);
      await audit(sql, {
        actorId: linked?.id ?? byEmail?.id ?? null,
        actorEmail: identity.email,
        action: 'login.failure',
        ip: meta.ip,
        detail: { ...detail, reason: decision.reason },
      });

      return { ok: false as const, reason: decision.reason, error: decision.message };
    }

    if (decision.kind === 'signin') {
      const userId = decision.userId;
      const [person] = await sql<{ email: string }[]>`select email from team_users where id = ${userId}`;
      const email = person?.email ?? identity.email;

      if (decision.link) {
        const inserted = await sql`
          insert into team_identities (provider, subject, user_id, email)
          values (${identity.provider}, ${identity.subject}, ${userId}, ${identity.email})
          on conflict (provider, subject) do nothing
          returning 1`;

        if (inserted.length > 0) {
          await audit(sql, { actorId: userId, actorEmail: email, action: 'identity.link', ip: meta.ip, detail });
        }
      } else {
        // Keep the email shown in Settings current (the provider account may have changed it).
        await sql`
          update team_identities set email = ${identity.email}
          where provider = ${identity.provider} and subject = ${identity.subject} and email <> ${identity.email}`;
      }

      await recordLoginAttempt(sql, email, meta.ip, true);
      await sql`update team_users set last_login_at = now() where id = ${userId}`;
      await audit(sql, { actorId: userId, actorEmail: email, action: 'login.oauth', ip: meta.ip, detail });

      return { ok: true as const, sessionToken: await createSession(sql, userId, meta), joined: null };
    }

    // Join from the invitation: the same steps as the invite page, with no password.
    const name = fallbackName(identity);

    const joined = await sql.begin(async (tx) => {
      const [invite] = inviteHash
        ? await tx<{ token_hash: string; email: string; role: PendingInvite['role'] }[]>`
            select token_hash, email, role from team_invites
            where token_hash = ${inviteHash} and used_at is null and expires_at > now()
            for update`
        : await tx<{ token_hash: string; email: string; role: PendingInvite['role'] }[]>`
            select token_hash, email, role from team_invites
            where email = ${identity.email} and used_at is null and expires_at > now()
            order by created_at desc limit 1
            for update`;

      if (!invite || invite.email.toLowerCase() !== identity.email) {
        return null;
      }

      const [user] = await tx<{ id: string }[]>`
        insert into team_users (email, name, password_hash, role, last_login_at)
        values (${invite.email}, ${name}, ${unusablePasswordHash()}, ${invite.role}, now())
        on conflict (email) do nothing
        returning id`;

      if (!user) {
        return null;
      }

      await tx`update team_invites set used_at = now(), used_by = ${user.id} where token_hash = ${invite.token_hash}`;
      await tx`
        insert into team_identities (provider, subject, user_id, email)
        values (${identity.provider}, ${identity.subject}, ${user.id}, ${identity.email})`;

      return { id: user.id, email: invite.email };
    });

    if (!joined) {
      return {
        ok: false as const,
        reason: 'invite-invalid' as const,
        error: 'This invite link is no longer valid. Ask your admin for a new one.',
      };
    }

    const base = { actorId: joined.id, actorEmail: joined.email, ip: meta.ip, detail };
    await audit(sql, { ...base, action: 'invite.accept' });
    await audit(sql, { ...base, action: 'identity.link' });

    return {
      ok: true as const,
      sessionToken: await createSession(sql, joined.id, meta),
      joined: { id: joined.id, email: joined.email, name },
    };
  });
}

/* ---------- Settings → Account ---------- */

export async function listSignInMethods(sql: Sql, env: TeamEnv, userId: string): Promise<SignInMethods> {
  const [user] = await sql<{ password_hash: string }[]>`select password_hash from team_users where id = ${userId}`;

  const rows = await sql<{ provider: string; subject: string; email: string; created_at: string }[]>`
    select provider, subject, email, created_at::text as created_at
    from team_identities where user_id = ${userId} order by created_at`;

  return {
    hasPassword: hasUsablePassword(user?.password_hash),
    identities: rows
      .filter((row) => isOAuthProvider(row.provider))
      .map((row): LinkedIdentity => ({
        provider: row.provider as LinkedIdentity['provider'],
        subject: row.subject,
        email: row.email,
        createdAt: row.created_at,
      })),
    available: configuredProviders(env),
  };
}

/** Removes one of the caller's linked sign-in methods, unless it is their only way in. */
export async function disconnectIdentity(
  sql: Sql,
  user: TeamUser,
  input: { provider?: unknown; subject?: unknown },
  meta?: RequestMeta,
): Promise<string | null> {
  const { provider, subject } = input;

  if (!isOAuthProvider(provider) || typeof subject !== 'string' || !subject || subject.length > 255) {
    return 'Unknown sign-in method.';
  }

  return sql.begin(async (tx) => {
    const [me] = await tx<{ password_hash: string }[]>`
      select password_hash from team_users where id = ${user.id} for update`;
    const identities = await tx<{ provider: string; subject: string }[]>`
      select provider, subject from team_identities where user_id = ${user.id}`;

    if (!identities.some((row) => row.provider === provider && row.subject === subject)) {
      return 'Unknown sign-in method.';
    }

    if (!canDisconnect({ hasPassword: hasUsablePassword(me?.password_hash), identities })) {
      return `${OAUTH_PROVIDER_LABELS[provider]} is your only way to sign in. Set a password first (use “Forgot password?” on the sign-in page), then disconnect it.`;
    }

    await tx`
      delete from team_identities where user_id = ${user.id} and provider = ${provider} and subject = ${subject}`;
    await audit(tx as unknown as Sql, {
      actorId: user.id,
      actorEmail: user.email,
      action: 'identity.unlink',
      ip: meta?.ip,
      detail: { provider },
    });

    return null;
  });
}
