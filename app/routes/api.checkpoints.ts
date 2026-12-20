import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { requestDevSync } from '~/lib/.server/infra/studio';
import {
  CheckpointError,
  listDataCheckpoints,
  restoreDataCheckpoint,
  restoreQaSnapshot,
  saveDataCheckpoint,
  saveQaSnapshot,
} from '~/lib/.server/team/checkpoints';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';

const noStore = { 'Cache-Control': 'no-store' };

function failure(error: unknown) {
  if (error instanceof CheckpointError) {
    return Response.json({ error: error.message }, { status: error.status, headers: noStore });
  }

  throw error;
}

// GET ?project=: the checkpoints that also kept the app's Dev data.
export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: noStore });
  }

  try {
    const project = new URL(request.url).searchParams.get('project');
    const checkpoints = await withSql(env, (sql) => listDataCheckpoints(sql, user, project));

    return Response.json({ checkpoints }, { headers: noStore });
  } catch (error) {
    return failure(error);
  }
}

// POST { op: 'save' | 'restore', project, messageId } or { op: 'qa-save' | 'qa-restore', project } around a QA run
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
    messageId?: unknown;
  } | null;

  try {
    if (body?.op === 'save') {
      const result = await withSql(env, async (sql) => {
        const saved = await saveDataCheckpoint(sql, user, body.project, body.messageId);

        // Apps with their own hosting also get this build turn committed to dev (debounced).
        await requestDevSync(sql, user, body.project, body.messageId).catch((error) => {
          console.error('Could not queue the dev commit', error instanceof Error ? error.message : error);
        });

        return saved;
      });
      return Response.json(result, { headers: noStore });
    }

    if (body?.op === 'restore') {
      const result = await withSql(env, (sql) =>
        restoreDataCheckpoint(sql, user, body.project, body.messageId, requestMeta(request)),
      );

      return Response.json(result, { headers: noStore });
    }

    // The automatic app check copies Dev data before it runs and puts it back after.
    if (body?.op === 'qa-save') {
      const result = await withSql(env, (sql) => saveQaSnapshot(sql, user, body.project));
      return Response.json(result, { headers: noStore });
    }

    if (body?.op === 'qa-restore') {
      const result = await withSql(env, (sql) => restoreQaSnapshot(sql, user, body.project));
      return Response.json(result, { headers: noStore });
    }

    return Response.json({ error: 'Unknown operation' }, { status: 400, headers: noStore });
  } catch (error) {
    return failure(error);
  }
}
