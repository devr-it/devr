import type { LoaderFunctionArgs } from 'react-router';
import { ActivityError, getActivity } from '~/lib/.server/team/activity';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';

const noStore = { 'Cache-Control': 'no-store' };

// GET ?project=<id or url id>: the project's activity, newest first.
export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: noStore });
  }

  const project = new URL(request.url).searchParams.get('project') ?? '';

  if (!project || project.length > 200) {
    return Response.json({ error: 'Missing project' }, { status: 400, headers: noStore });
  }

  try {
    const events = await withSql(env, (sql) => getActivity(sql, user, project));
    return Response.json({ events }, { headers: noStore });
  } catch (error) {
    if (error instanceof ActivityError) {
      return Response.json({ error: error.message }, { status: error.status, headers: noStore });
    }

    throw error;
  }
}
