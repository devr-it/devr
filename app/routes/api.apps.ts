import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { readJsonBody } from '~/lib/.server/api/read-body';
import {
  AppError,
  getAppState,
  promoteToProd,
  publishToDev,
  rollback,
  syncBackend,
  syncManifest,
} from '~/lib/.server/team/apps';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';

/*
 * Publishing for team mode:
 *   GET  /api/apps?project=<id>                      → app state (links, releases)
 *   POST /api/apps {op:'publish', project, files, note} → new release, live on Dev
 *   POST /api/apps {op:'promote', project}            → Prod = Dev's release
 *   POST /api/apps {op:'rollback', project, env, releaseId}
 */

const NO_STORE = { 'Cache-Control': 'no-store' };

function fail(error: unknown) {
  if (error instanceof AppError) {
    return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE });
  }

  console.error('Apps API failed', error);

  return Response.json({ error: 'Publishing failed. Try again.' }, { status: 500, headers: NO_STORE });
}

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: NO_STORE });
  }

  try {
    const project = new URL(request.url).searchParams.get('project');

    // Postgres rejects text with a null byte; that is a bad request, not a server error.
    if (project !== null && (project.includes('\u0000') || project.length > 200)) {
      return Response.json({ error: 'Unknown project' }, { status: 400, headers: NO_STORE });
    }

    const state = await withSql(env, (sql) => getAppState(sql, env, user, project));

    return Response.json(state, { headers: NO_STORE });
  } catch (error) {
    return fail(error);
  }
}

export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: NO_STORE });
  }

  let body: Record<string, unknown>;

  try {
    body = (await readJsonBody(request, { maxBytes: 90 * 1024 * 1024 })) as Record<string, unknown>;
  } catch {
    return Response.json({ error: 'The upload is too large or malformed.' }, { status: 413, headers: NO_STORE });
  }

  const meta = requestMeta(request);

  try {
    if (body?.op === 'manifest-sync') {
      const synced = await withSql(env, (sql) => syncManifest(sql, user, body.project, body.manifest));
      return Response.json(synced, { headers: NO_STORE });
    }

    if (body?.op === 'backend-sync') {
      const synced = await withSql(env, (sql) => syncBackend(sql, env, user, body.project, body.config));
      return Response.json(synced, { headers: NO_STORE });
    }

    const result = await withSql(env, async (sql) => {
      switch (body?.op) {
        case 'publish':
          await publishToDev(sql, user, body.project, body.files, body.note, meta);
          break;
        case 'promote':
          await promoteToProd(sql, user, body.project, meta, body.overrideSecurity === true);
          break;
        case 'rollback':
          await rollback(sql, user, body.project, body.env, body.releaseId, meta, body.overrideSecurity === true);
          break;
        default:
          throw new AppError('Unknown operation.');
      }

      return getAppState(sql, env, user, body.project);
    });

    return Response.json(result, { headers: NO_STORE });
  } catch (error) {
    return fail(error);
  }
}
