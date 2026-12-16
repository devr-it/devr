import type { ActionFunctionArgs } from 'react-router';
import { heartbeat } from '~/lib/.server/team/presence';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';

const noStore = { 'Cache-Control': 'no-store' };

// POST { project, generating?, leave? }: heartbeat for the open project.
export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: noStore });
  }

  const body = (await request.json().catch(() => ({}))) as { project?: unknown; generating?: unknown; leave?: unknown };

  if (typeof body.project !== 'string' || !body.project || body.project.length > 200) {
    return Response.json({ error: 'Missing project' }, { status: 400, headers: noStore });
  }

  const project = body.project;

  const state = await withSql(env, (sql) =>
    heartbeat(sql, user, project, body.generating === true, body.leave === true),
  );

  return Response.json({ result: state }, { headers: noStore });
}
