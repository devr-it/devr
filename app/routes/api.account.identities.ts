import type { ActionFunctionArgs } from 'react-router';
import { disconnectIdentity, listSignInMethods } from '~/lib/.server/team/oauth-signin';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';

const noStore = { 'Cache-Control': 'no-store' };

// DELETE { provider, subject }: the signed-in member disconnects one of their Google or GitHub sign-ins.
export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: noStore });
  }

  if (request.method !== 'DELETE') {
    return Response.json({ error: 'Method not allowed' }, { status: 405, headers: { ...noStore, Allow: 'DELETE' } });
  }

  const body = (await request.json().catch(() => ({}))) as { provider?: unknown; subject?: unknown };

  return withSql(env, async (sql) => {
    const error = await disconnectIdentity(sql, user, body, requestMeta(request));

    if (error) {
      return Response.json({ error }, { status: 400, headers: noStore });
    }

    return Response.json({ methods: await listSignInMethods(sql, env, user.id) }, { headers: noStore });
  });
}
