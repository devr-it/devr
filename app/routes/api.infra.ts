import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { requestStackPublish, setProjectStack, withHosting } from '~/lib/.server/hosting/service';
import {
  getInfraDetails,
  getInfraLogs,
  getInfraView,
  getMigrationReview,
  MigrationBlockedError,
  requestInfraChange,
  type InfraOperation,
} from '~/lib/.server/infra/studio';
import { AppError } from '~/lib/.server/team/apps';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';

/*
 * Own hosting for a published app (Railway project, database, GitHub repo):
 *   GET  /api/infra?project=<id>                  → status, steps, addresses
 *   GET  /api/infra?project=<id>&view=deployments → recent deployments (live from the provider)
 *   GET  /api/infra?project=<id>&view=logs&env=production|dev → the app's last log lines
 *   GET  /api/infra?project=<id>&view=migrations → database updates Publish would run, and any that lose data
 *   POST /api/infra {op:'publish', project, note?, acknowledged?} → publish by the app's stack (Railway, code to GitHub);
 *        acknowledged names the risky migrations the person confirmed (409 with `migrations` otherwise)
 *   POST /api/infra {op:'stack', project, stack?, reset?, pick?} → this app's own choice (owner or admin)
 *   POST /api/infra {op:'redeploy'|'rollback'|'add-domain'|'archive'|'restore'|'retry', project, ...}
 *
 * Work happens in the background worker; this route only reads and enqueues.
 * Answers carry statuses and addresses only, never provider ids or keys.
 */

const NO_STORE = { 'Cache-Control': 'no-store' };

const CHANGES: InfraOperation[] = ['redeploy', 'rollback', 'add-domain', 'archive', 'restore', 'retry'];

function fail(error: unknown) {
  if (error instanceof MigrationBlockedError) {
    return Response.json({ error: error.message, migrations: error.review }, { status: 409, headers: NO_STORE });
  }

  if (error instanceof AppError) {
    return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE });
  }

  console.error('Infra API failed', error instanceof Error ? error.message : error);

  return Response.json({ error: 'Something went wrong. Try again.' }, { status: 500, headers: NO_STORE });
}

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: NO_STORE });
  }

  const url = new URL(request.url);
  const project = url.searchParams.get('project');
  const view = url.searchParams.get('view');

  try {
    const result = await withSql<unknown>(env, (sql) => {
      if (view === 'deployments') {
        return getInfraDetails(sql, env, user, project);
      }

      if (view === 'logs') {
        return getInfraLogs(sql, env, user, project, url.searchParams.get('env'));
      }

      if (view === 'migrations') {
        return getMigrationReview(sql, user, project);
      }

      return getInfraView(sql, env, user, project).then((view) => withHosting(sql, env, user, project, view));
    });

    return Response.json(result, { headers: NO_STORE });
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

  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405, headers: NO_STORE });
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;

  if (!body || typeof body !== 'object') {
    return Response.json({ error: 'Malformed request.' }, { status: 400, headers: NO_STORE });
  }

  const meta = requestMeta(request);

  try {
    const result = await withSql<unknown>(env, (sql) => {
      if (body.op === 'publish') {
        return requestStackPublish(
          sql,
          env,
          user,
          body.project,
          { note: body.note, acknowledged: body.acknowledged },
          meta,
        );
      }

      if (body.op === 'stack') {
        return setProjectStack(
          sql,
          env,
          user,
          body.project,
          { stack: body.stack, reset: body.reset, pick: body.pick },
          meta,
        );
      }

      if (CHANGES.includes(body.op as InfraOperation)) {
        return requestInfraChange(sql, env, user, body.project, body.op as InfraOperation, body, meta).then((view) =>
          withHosting(sql, env, user, body.project, view),
        );
      }

      throw new AppError('Unknown operation.');
    });

    return Response.json(result, { headers: NO_STORE });
  } catch (error) {
    return fail(error);
  }
}
