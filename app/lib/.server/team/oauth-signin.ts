import { createSession, getUserForToken, HANDOVER_CONFIRM_MINUTES, type NewAccount, type TeamUser } from './auth';
import { configuredProviders, type ProviderIdentity } from './oauth';
import { createOrganization } from './organizations';
import { hasUsablePassword, sha256Hex, unusablePasswordHash } from './password';
import { audit, isThrottled, recentFailures, recordLoginAttempt, type RequestMeta } from './security';
import { allowSignupAttempt, SIGNUP_LIMITED_MESSAGE } from './signup-limits';
import { withSql, withSystem, type Sql, type TeamEnv } from './sql';
import {
  canDisconnect,
  decideSignIn,
  isOAuthProvider,
  OAUTH_PROVIDER_LABELS,
  type HandoverConfirmation,
  type KnownPerson,
  type LinkedIdentity,
  type OAuthIntent,
  type PendingInvite,
  type RefusalReason,
  type SignInMethods,
  unverifiedAccountMessage,
} from '~/lib/team/oauth';

/*
 * The database half of "Continue with Google / GitHub": who the provider
 * account belongs to (team_identities), the rules in decideSignIn
 * (app/lib/team/oauth.ts), and the sign-in, the invitation it accepts, or the
 * refusal. Callback attempts count toward the same sign-in throttle as
 * passwords (team_login_attempts).
 *
 * The person is not known until the provider answers, so the whole callback
 * runs on the system path ('auth.oauth'); every row it writes names its
 * organization: the person's own, the invitation's, or (Devr Cloud signup)
 * the new one.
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
  | {
      ok: true;
      sessionToken: string;
      joined: NewAccount | null;
      signedUp?: boolean;

      /** The organization the person joined or created (its welcome email is queued there). */
      orgId?: string;

      /** Came from an invitation that still waits: the email already had an account, so nothing was joined. */
      inviteWaiting?: boolean;
    }
  | { ok: false; reason: RefusalReason | 'throttled'; error: string };

export interface OAuthSignInOptions {
  /** Why the flow was started (from the signed flow cookie). */
  intent?: OAuthIntent;

  /** Anyone may sign up on this server (Devr Cloud). */
  signupOpen?: boolean;
}

const fallbackName = (identity: ProviderIdentity) => identity.name || identity.email.split('@')[0].slice(0, 80);

export async function completeOAuthSignIn(
  env: TeamEnv,
  identity: ProviderIdentity,
  inviteToken: string | null,
  meta: RequestMeta,
  options: OAuthSignInOptions = {},
): Promise<OAuthSignInResult> {
  const inviteHash = inviteToken ? await sha256Hex(inviteToken) : null;
  const detail = { provider: identity.provider };

  return withSystem(env, 'auth.oauth', async (sql) => {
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
      select u.id, u.email, u.disabled, u.email_unverified as "emailUnverified",
        (u.role = 'owner' and not exists (
          select 1 from team_users other where other.org_id = u.org_id and other.id <> u.id
        )) as "soleOwner"
      from team_users u where u.email = ${identity.email}`;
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
      intent: options.intent,
      signupOpen: options.signupOpen,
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

      if (decision.takeover) {
        const taken = await takeOverUnverifiedAccount(sql, userId, identity.email);

        if (!taken) {
          await recordOAuthFailure(sql, meta.ip, identity.email);

          return {
            ok: false as const,
            reason: 'unverified-account' as const,
            error: unverifiedAccountMessage(identity.email),
          };
        }

        await audit(sql, {
          actorId: userId,
          actorEmail: email,
          action: 'identity.takeover',
          ip: meta.ip,
          detail,
        });
      }

      if (decision.link) {
        const inserted = await sql`
          insert into team_identities (org_id, provider, subject, user_id, email)
          select org_id, ${identity.provider}, ${identity.subject}, id, ${identity.email}
          from team_users where id = ${userId}
          on conflict (provider, subject) do nothing
          returning 1`;

        if (inserted.length > 0) {
          await audit(sql, { actorId: userId, actorEmail: email, action: 'identity.link', ip: meta.ip, detail });
        }

        await markEmailVerified(sql, userId, identity.email);
      } else {
        // Keep the email shown in Settings current (the provider account may have changed it).
        await sql`
          update team_identities set email = ${identity.email}
          where provider = ${identity.provider} and subject = ${identity.subject} and email <> ${identity.email}`;
        await markEmailVerified(sql, userId, identity.email);
      }

      await recordLoginAttempt(sql, email, meta.ip, true);
      await sql`update team_users set last_login_at = now() where id = ${userId}`;
      await audit(sql, { actorId: userId, actorEmail: email, action: 'login.oauth', ip: meta.ip, detail });

      return {
        ok: true as const,
        sessionToken: await createSession(sql, userId, meta),
        joined: null,
        ...(inviteFromLink ? { inviteWaiting: true } : {}),
      };
    }

    const name = fallbackName(identity);

    // Devr Cloud signup: a new organization, owned by this person (the provider verified the email).
    if (decision.kind === 'signup') {
      if (!(await allowSignupAttempt(sql, meta.ip, identity.email))) {
        return { ok: false as const, reason: 'throttled' as const, error: SIGNUP_LIMITED_MESSAGE };
      }

      const created = await createOrganization(sql, {
        email: identity.email,
        name,
        passwordHash: unusablePasswordHash(),
      });

      if (!created) {
        return {
          ok: false as const,
          reason: 'no-account' as const,
          error: 'That email already has an account. Sign in instead.',
        };
      }

      const { user, org } = created;

      await sql`
        insert into team_identities (org_id, provider, subject, user_id, email)
        values (${org.id}, ${identity.provider}, ${identity.subject}, ${user.id}, ${identity.email})
        on conflict (provider, subject) do nothing`;
      await sql`update team_users set last_login_at = now() where id = ${user.id}`;

      const base = { orgId: org.id, actorId: user.id, actorEmail: user.email, ip: meta.ip, detail };
      await audit(sql, { ...base, action: 'signup' });
      await audit(sql, { ...base, action: 'identity.link' });

      return {
        ok: true as const,
        sessionToken: await createSession(sql, user.id, meta),
        joined: { id: user.id, email: user.email, name },
        signedUp: true,
        orgId: org.id,
      };
    }

    // Join from the invitation: the same steps as the invite page, with no password.
    const joined = await sql.begin(async (tx) => {
      const [invite] = inviteHash
        ? await tx<{ token_hash: string; email: string; role: PendingInvite['role']; org_id: string }[]>`
            select token_hash, email, role, org_id from team_invites
            where token_hash = ${inviteHash} and used_at is null and expires_at > now()
            for update`
        : await tx<{ token_hash: string; email: string; role: PendingInvite['role']; org_id: string }[]>`
            select token_hash, email, role, org_id from team_invites
            where email = ${identity.email} and used_at is null and expires_at > now()
            order by created_at desc limit 1
            for update`;

      if (!invite || invite.email.toLowerCase() !== identity.email) {
        return null;
      }

      const [user] = await tx<{ id: string }[]>`
        insert into team_users (org_id, email, name, password_hash, role, last_login_at)
        values (${invite.org_id}, ${invite.email}, ${name}, ${unusablePasswordHash()}, ${invite.role}, now())
        on conflict (email) do nothing
        returning id`;

      if (!user) {
        return null;
      }

      await tx`update team_invites set used_at = now(), used_by = ${user.id} where token_hash = ${invite.token_hash}`;
      await tx`
        insert into team_identities (org_id, provider, subject, user_id, email)
        values (${invite.org_id}, ${identity.provider}, ${identity.subject}, ${user.id}, ${identity.email})`;

      return { id: user.id, email: invite.email, orgId: invite.org_id };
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
      orgId: joined.orgId,
    };
  });
}

/*
 * The provider has verified this address, so an account with the same email now has
 * it confirmed (signup asked for that confirmation). Only when the addresses match.
 */
async function markEmailVerified(sql: Sql, userId: string, verifiedEmail: string) {
  await sql`
    update team_users set email_unverified = false
    where id = ${userId} and email_unverified and email = ${verifiedEmail.trim().toLowerCase()}`;
}

/*
 * An unconfirmed email signup whose address a provider has now verified for someone
 * else's sign-in: whoever made the account never proved they own the address, so it
 * is handed to the person who did. Its password stops working, every session ends,
 * open reset, confirmation and invitation links stop working, and other sign-in methods
 * and personal AI keys on it are removed; the email is then confirmed. Only for an owner whose
 * organization has nobody else in it (decideSignIn), checked again here under lock.
 */
async function takeOverUnverifiedAccount(sql: Sql, userId: string, verifiedEmail: string): Promise<boolean> {
  return sql.begin(async (tx) => {
    const [account] = await tx<{ id: string }[]>`
      select u.id from team_users u
      where u.id = ${userId} and u.email = ${verifiedEmail.trim().toLowerCase()} and u.email_unverified
        and u.role = 'owner'
        and not exists (select 1 from team_users other where other.org_id = u.org_id and other.id <> u.id)
      for update`;

    if (!account) {
      return false;
    }

    await tx`
      update team_users set password_hash = ${unusablePasswordHash()}, email_unverified = false where id = ${userId}`;
    await tx`delete from team_sessions where user_id = ${userId}`;
    await tx`delete from team_password_resets where user_id = ${userId} and used_at is null`;
    await tx`delete from email_verifications where user_id = ${userId} and used_at is null`;
    await tx`delete from team_identities where user_id = ${userId}`;
    await tx`delete from member_ai_keys where user_id = ${userId}`;

    // An open invitation would let whoever made the account back into the organization.
    await tx`
      delete from team_invites
      where used_at is null and org_id = (select org_id from team_users where id = ${userId})`;

    return true;
  }) as Promise<boolean>;
}

/* ---------- confirming it is you ---------- */

/*
 * An owner with no password confirms a handover by signing in with Google or GitHub
 * again. Only a provider account already connected to the person signed in here counts,
 * so a stolen session alone is not enough. Nothing else happens: no new session, no
 * new connection, no invitation. transferOwnership uses the confirmation up.
 */
export async function confirmIdentity(
  env: TeamEnv,
  identity: ProviderIdentity,
  sessionToken: string | undefined,
  meta: RequestMeta,
): Promise<{ ok: true } | { ok: false; throttled?: true; error: string }> {
  const label = OAUTH_PROVIDER_LABELS[identity.provider];

  return withSystem(env, 'auth.oauth', async (sql) => {
    const user = await getUserForToken(sql, sessionToken);

    if (!sessionToken || !user) {
      return { ok: false as const, error: 'You’re signed out. Sign in, then try again.' };
    }

    if (await oauthThrottled(sql, meta.ip, user.email)) {
      return {
        ok: false as const,
        throttled: true as const,
        error: 'Too many sign-in attempts. Wait 15 minutes and try again.',
      };
    }

    const base = { actorId: user.id, actorEmail: user.email, ip: meta.ip };

    const [linked] = await sql`
      select 1 from team_identities
      where provider = ${identity.provider} and subject = ${identity.subject} and user_id = ${user.id}`;

    if (!linked) {
      await recordOAuthFailure(sql, meta.ip, user.email);
      await audit(sql, {
        ...base,
        action: 'login.failure',
        detail: { provider: identity.provider, reason: 'confirm-mismatch' },
      });

      return {
        ok: false as const,
        error: `You’re signed in to Devr as ${user.email}, but you chose the ${label} account ${identity.email}, which isn’t connected to it. Try again with the ${label} account you use for Devr.`,
      };
    }

    await sql`
      update team_sessions set identity_confirmed_at = now()
      where token_hash = ${await sha256Hex(sessionToken)} and user_id = ${user.id}`;
    await audit(sql, { ...base, action: 'identity.confirm', detail: { provider: identity.provider } });

    return { ok: true as const };
  });
}

/** How this owner confirms a handover: with their password, or with a provider they sign in with. */
export async function handoverConfirmation(
  env: TeamEnv,
  user: TeamUser,
  sessionToken: string | undefined,
): Promise<HandoverConfirmation> {
  return withSql(env, async (sql) => {
    const methods = await listSignInMethods(sql, env, user.id);

    if (methods.hasPassword) {
      return { method: 'password' as const };
    }

    const [confirmed] = await sql`
      select 1 from team_sessions
      where token_hash = ${sessionToken ? await sha256Hex(sessionToken) : ''} and user_id = ${user.id}
        and identity_confirmed_at > now() - make_interval(mins => ${HANDOVER_CONFIRM_MINUTES})`;

    return {
      method: 'provider' as const,
      providers: methods.available.filter((provider) => methods.identities.some((row) => row.provider === provider)),
      confirmed: Boolean(confirmed),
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
