import crypto from 'node:crypto';

/*
 * App invites: Devr (Studio) records an invite with a hashed one-time token
 * and emails a link to <mount>_api/auth/invite?token=... The link opens a small
 * page here; pressing Join (a POST, so mail scanners that open links do not use
 * it up) creates or re-activates the app user with the invited role and signs
 * them in. Tokens are single use and expire after 7 days (set by Studio).
 */

export const INVITE_TOKEN = /^[A-Za-z0-9_-]{20,128}$/;
const MAX_FORM = 8 * 1024;
export const PLACEHOLDER_PASSWORD = 'invite';

export const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

export function validToken(value) {
  return typeof value === 'string' && INVITE_TOKEN.test(value) ? value : null;
}

/** A password is optional when joining; when given it follows the sign-up rules. */
export function checkJoinPassword(value) {
  const password = typeof value === 'string' ? value : '';

  if (!password) {
    return { password: null };
  }

  if (password.length < 8) {
    return { error: 'Use a password of at least 8 characters, or leave it empty.' };
  }

  if (password.length > 256) {
    return { error: 'That password is too long.' };
  }

  return { password };
}

/** The role from the invite, or the least privileged role if the app no longer has it. */
export function inviteRole(role, roles) {
  const list = Array.isArray(roles) ? roles : [];
  return list.includes(role) ? role : list[list.length - 1];
}

export async function readForm(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;

    if (size > MAX_FORM) {
      return null;
    }

    chunks.push(chunk);
  }

  return new URLSearchParams(Buffer.concat(chunks).toString('utf-8'));
}

/** A cross-site form must not join on someone's behalf: the Origin, when sent, has to be this host. */
export function sameOrigin(req) {
  const origin = req.headers.origin;

  if (!origin || origin === 'null') {
    return !origin;
  }

  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim();

  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * Redeems an invite. The store does the database work (sqlInviteStore below,
 * or an in-memory one in tests). Returns { user, invite } or { error, code }.
 */
export async function acceptInvite(store, { token, password, roles, hashPassword }) {
  const valid = validToken(token);

  if (!valid) {
    return { error: 'This invite link is not complete. Open it again from the email.', code: 'invalid' };
  }

  const checked = checkJoinPassword(password);

  if (checked.error) {
    return { error: checked.error, code: 'password' };
  }

  // Single use: claiming marks it accepted in the same statement.
  const invite = await store.claimInvite(sha256(valid));

  if (!invite) {
    return {
      error: 'This invite has expired, was cancelled or was already used. Ask the person who invited you for a new one.',
      code: 'expired',
    };
  }

  const role = inviteRole(invite.role, roles);
  const passwordHash = checked.password ? await hashPassword(checked.password) : PLACEHOLDER_PASSWORD;
  const existing = await store.findUser(invite.email);
  let user;

  if (existing) {
    /*
     * The invite proves who owns the email. Anyone who signed up with it
     * before is signed out and their password stops working.
     */
    user = await store.activateUser(existing.id, { role, passwordHash });
    await store.endSessions(existing.id);
  } else {
    user = await store.createUser({ email: invite.email, name: invite.name ?? '', role, passwordHash });
  }

  await store.linkInvite(invite.id, user.id);
  await store.audit({ email: invite.email, target: `${invite.appName || 'app'}: joined as ${role}` });

  return { user, invite };
}

/** Database side of acceptInvite for one app and environment. */
export function sqlInviteStore(sql, ctx) {
  return {
    async peekInvite(tokenHash) {
      const [row] = await sql`
        select email, role, app_name from app_invites
        where token_hash = ${tokenHash} and app_id = ${ctx.appId} and env = ${ctx.env}
          and accepted_at is null and revoked_at is null and expires_at > now()`;

      return row ? { email: row.email, role: row.role, appName: row.app_name } : null;
    },
    async claimInvite(tokenHash) {
      const [row] = await sql`
        update app_invites set accepted_at = now()
        where token_hash = ${tokenHash} and app_id = ${ctx.appId} and env = ${ctx.env}
          and accepted_at is null and revoked_at is null and expires_at > now()
        returning id, email, role, app_name`;

      return row ? { id: row.id, email: row.email, role: row.role, appName: row.app_name } : null;
    },
    async findUser(email) {
      const [row] = await sql`
        select id from app_users where app_id = ${ctx.appId} and env = ${ctx.env} and email = ${email}`;
      return row ?? null;
    },
    async activateUser(id, { role, passwordHash }) {
      const [row] = await sql`
        update app_users set disabled = false, role = ${role}, password_hash = ${passwordHash}
        where id = ${id}
        returning id, email, name, role, created_at`;
      return row;
    },
    async createUser({ email, name, role, passwordHash }) {
      const [row] = await sql`
        insert into app_users (app_id, env, email, name, password_hash, role)
        values (${ctx.appId}, ${ctx.env}, ${email}, ${name}, ${passwordHash}, ${role})
        on conflict (app_id, env, email) do update
          set disabled = false, role = excluded.role, password_hash = excluded.password_hash
        returning id, email, name, role, created_at`;
      return row;
    },
    async endSessions(userId) {
      await sql`delete from app_sessions where user_id = ${userId}`;
    },
    async linkInvite(inviteId, userId) {
      await sql`update app_invites set user_id = ${userId} where id = ${inviteId}`;
    },
    async audit({ email, target }) {
      await sql`
        insert into team_audit (actor_email, action, target)
        values (${email}, 'app.invite_accept', ${`${target} (${ctx.env === 'dev' ? 'Dev' : 'Prod'})`})`.catch(
        () => undefined,
      );
    },
  };
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/**
 * The page behind the invite link. kind: 'join' (form), 'invalid' (expired or used).
 * Light and dark, no scripts.
 */
export function invitePage({ kind, appName, email, role, token, error }) {
  const app = escapeHtml(appName || 'this app');
  const title = kind === 'join' ? `Join ${app}` : 'This invite can’t be used';

  const body =
    kind === 'join'
      ? `<h1>Join ${app}</h1>
<p class="lead">You were invited as <strong>${escapeHtml(email)}</strong>${role ? ` with the <strong>${escapeHtml(role)}</strong> role` : ''}.</p>
${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
<form method="post">
<input type="hidden" name="token" value="${escapeHtml(token)}">
<label for="password">Choose a password <span class="muted">(optional)</span></label>
<input id="password" name="password" type="password" autocomplete="new-password" minlength="8" maxlength="256" aria-describedby="password-help">
<p id="password-help" class="help">With a password you can sign in again later. Without one, ask for a new link when you need it.</p>
<button type="submit">Join ${app}</button>
</form>`
      : `<h1>${title}</h1>
<p class="lead">${escapeHtml(error || 'This invite has expired, was cancelled or was already used. Ask the person who invited you for a new one.')}</p>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex">
<title>${title}</title><style>
:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text",Inter,"Segoe UI",sans-serif;background:#f7f4f1;color:#16171d;padding:16px;box-sizing:border-box}
.c{background:#fff;border-radius:20px;padding:32px 36px;box-shadow:0 20px 48px rgba(0,0,0,.08);max-width:420px;width:100%;box-sizing:border-box}
h1{font-size:22px;letter-spacing:-.02em;margin:0 0 6px}.lead{margin:0 0 18px;color:#55565c}
label{display:block;font-weight:600;font-size:13px;margin-bottom:6px}.muted,.help{color:#8e8e93;font-weight:400}.help{font-size:12.5px;margin:6px 0 18px}
input[type=password]{width:100%;box-sizing:border-box;height:40px;border-radius:10px;border:1px solid #d9d6d2;padding:0 12px;font:inherit;background:#fff;color:inherit}
input:focus-visible,button:focus-visible{outline:3px solid #c8471f66;outline-offset:2px}
button{width:100%;height:42px;border:0;border-radius:12px;background:#c8471f;color:#fff;font:600 15px/1 inherit;font-family:inherit;cursor:pointer}
button:hover{background:#b23d19}
.error{background:#fdecea;color:#a1261b;border-radius:10px;padding:8px 12px;margin:0 0 16px;font-size:13.5px}
@media (prefers-color-scheme:dark){body{background:#0b0b0d;color:#f5f5f7}.c{background:#1c1c1e;box-shadow:none}.lead{color:#a1a1a6}
input[type=password]{background:#2c2c2e;border-color:#3a3a3c}.error{background:#3b1714;color:#ffb4a9}}
</style></head><body><main class="c">${body}</main></body></html>`;
}
