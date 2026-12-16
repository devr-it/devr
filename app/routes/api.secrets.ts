import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import {
  deleteProjectSecret,
  listProjectSecrets,
  SecretError,
  setProjectSecret,
} from '~/lib/.server/team/project-secrets';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';

const noStore = { 'Cache-Control': 'no-store' };

function failure(error: unknown) {
  if (error instanceof SecretError) {
    return Response.json({ error: error.message }, { status: error.status, headers: noStore });
  }

  throw error;
}

// GET ?project=: names and hints only; values are never returned.
export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: noStore });
  }

  try {
    const project = new URL(request.url).searchParams.get('project');
    const secrets = await withSql(env, (sql) => listProjectSecrets(sql, user, project));

    return Response.json({ secrets }, { headers: noStore });
  } catch (error) {
    return failure(error);
  }
}

// POST { op: 'set', project, env, name, value } | { op: 'delete', project, env, name }
export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: noStore });
  }

  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405, headers: noStore });
  }

  const body = (await request.json().catch(() => null)) as {
    op?: unknown;
    project?: unknown;
    env?: unknown;
    name?: unknown;
    value?: unknown;
  } | null;

  try {
    if (body?.op === 'set') {
      const result = await withSql(env, (sql) => setProjectSecret(sql, env, user, body, requestMeta(request)));
      return Response.json(result, { headers: noStore });
    }

    if (body?.op === 'delete') {
      const result = await withSql(env, (sql) => deleteProjectSecret(sql, user, body, requestMeta(request)));
      return Response.json(result, { headers: noStore });
    }

    return Response.json({ error: 'Unknown operation' }, { status: 400, headers: noStore });
  } catch (error) {
    return failure(error);
  }
}
