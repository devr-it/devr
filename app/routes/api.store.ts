import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { projectRuntimeChoice } from '~/lib/.server/project-runtime-choice';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { runStoreOperation, StoreError } from '~/lib/.server/team/store';

const noStore = { 'Cache-Control': 'no-store' };

/*
 * GET reports whether team storage is active and who is signed in, so the
 * browser knows to use the server instead of IndexedDB.
 */
export async function loader({ context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  // The same decision the page's isolation headers follow.
  const sandboxes = projectRuntimeChoice(env) === 'sandboxes';

  if (!isTeamModeConfigured(env)) {
    return Response.json({ teamMode: false, sandboxes }, { headers: noStore });
  }

  const user = context.teamUser;

  return Response.json(
    {
      teamMode: true,
      sandboxes,
      user: user ? { id: user.id, name: user.name, email: user.email, role: user.role } : null,
    },
    { headers: noStore },
  );
}

// POST { op, args } runs one project-store operation for the signed-in member.
export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env)) {
    return Response.json({ error: 'Team storage is not configured' }, { status: 404, headers: noStore });
  }

  if (!user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: noStore });
  }

  if (!(request.headers.get('Content-Type') ?? '').includes('application/json')) {
    return Response.json({ error: 'Expected JSON' }, { status: 415, headers: noStore });
  }

  let body: { op?: unknown; args?: unknown };

  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON' }, { status: 400, headers: noStore });
  }

  try {
    const result = await withSql(env, (sql) => runStoreOperation(sql, user, body.op, body.args));

    return Response.json({ result: result ?? null }, { headers: noStore });
  } catch (error) {
    if (error instanceof StoreError) {
      return Response.json({ error: error.message, ...error.details }, { status: error.status, headers: noStore });
    }

    console.error('Project store operation failed', body.op, error);

    return Response.json(
      { error: 'Could not save or load the project. Try again.' },
      { status: 500, headers: noStore },
    );
  }
}
