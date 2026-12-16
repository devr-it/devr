import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { getEdition } from '~/lib/.server/edition';
import type { TeamUser } from '~/lib/.server/team/auth';
import { createRateLimiter } from '~/lib/.server/team/key-test';
import {
  aiKeysPolicy,
  listMemberKeys,
  removeMemberKey,
  saveMemberKey,
  setAiKeysPolicy,
} from '~/lib/.server/team/member-keys';
import { clientIp, requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured, withSql, type Sql } from '~/lib/.server/team/sql';
import type { MemberKeyActionResult, MemberKeysView } from '~/lib/team/member-keys';
import { ROUTED_PROVIDERS } from '~/lib/team/model-catalog';
import { isAdminRole, isOwnerRole } from '~/lib/team/roles';
import { PROVIDER_LIST } from '~/utils/constants';

/*
 * A signed-in person's own AI keys: list (never the values), save (tested with the provider
 * first), remove. Admins also choose whether people may fall back to the team's keys.
 */

// Saving tests the key with the provider: a few tries are fine, a script is not.
const perUser = createRateLimiter({ limit: 10, windowMs: 60_000 });
const perIp = createRateLimiter({ limit: 30, windowMs: 60_000 });

const json = (body: MemberKeyActionResult | MemberKeysView, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

function teamProviders(env: Record<string, unknown>): string[] {
  return PROVIDER_LIST.filter((provider) => {
    const value = provider.config?.apiTokenKey ? env[provider.config.apiTokenKey] : undefined;
    return typeof value === 'string' && value.trim().length > 0 && !value.includes('your_');
  })
    .map((provider) => provider.name)
    .filter((name) => (ROUTED_PROVIDERS as readonly string[]).includes(name));
}

async function view(sql: Sql, env: Record<string, unknown>, user: TeamUser): Promise<MemberKeysView> {
  const [keys, policy] = await Promise.all([listMemberKeys(sql, user.id), aiKeysPolicy(sql)]);
  return {
    keys,
    policy,
    teamProviders: teamProviders(env),
    isAdmin: isAdminRole(user.role),
    isOwner: isOwnerRole(user.role),
  };
}

export async function loader({ context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return json({ ok: false, message: 'Sign in first.' }, 401);
  }

  return json(await withSql(env, (sql) => view(sql, env as Record<string, unknown>, user)));
}

export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return json({ ok: false, message: 'Sign in first.' }, 401);
  }

  // Devr Cloud runs on the platform's AI keys and charges credits: personal keys can't be added there.
  if ((await getEdition(env)).platformKeysOnly) {
    return json({ ok: false, message: 'Devr Cloud uses its own AI. Personal keys aren’t used here.' }, 403);
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const intent = body?.intent;
  const meta = requestMeta(request);

  return withSql(env, async (sql) => {
    let result: MemberKeyActionResult;

    if (intent === 'save') {
      if (!perUser.take(user.id) || !perIp.take(clientIp(request))) {
        return json({ ok: false, message: 'That’s a lot of tries in a row. Wait a minute and try again.' });
      }

      result = await saveMemberKey(sql, env, user, body?.provider, body?.value, meta);
    } else if (intent === 'remove') {
      result = await removeMemberKey(sql, user, body?.provider, meta);
    } else if (intent === 'policy') {
      result = await setAiKeysPolicy(sql, user, body?.policy, meta);
    } else {
      result = { ok: false, message: 'Unknown request.' };
    }

    return json({ ...result, view: await view(sql, env as Record<string, unknown>, user) });
  });
}
