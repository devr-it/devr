import type { ActionFunctionArgs } from 'react-router';
import { updateOwnName } from '~/lib/.server/team/account';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';

const noStore = { 'Cache-Control': 'no-store' };

// PATCH { name }: the signed-in member changes their own display name.
export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: noStore });
  }

  if (request.method !== 'PATCH') {
    return Response.json({ error: 'Method not allowed' }, { status: 405, headers: { ...noStore, Allow: 'PATCH' } });
  }

  const body = (await request.json().catch(() => ({}))) as { name?: unknown };
  const result = await withSql(env, (sql) => updateOwnName(sql, user, body.name));

  if ('error' in result) {
    return Response.json(result, { status: 400, headers: noStore });
  }

  return Response.json(result, { headers: noStore });
}
