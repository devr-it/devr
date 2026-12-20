import type { LoaderFunctionArgs } from 'react-router';
import { getAppAdmin, getAppFile } from '~/lib/.server/team/app-admin';
import { AppError } from '~/lib/.server/team/apps';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';

const noStore = { 'Cache-Control': 'no-store' };

// GET ?slug=&env=dev|prod&collection=&offset=: a published app's users and records (read-only view).
export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: noStore });
  }

  const url = new URL(request.url);

  try {
    // ?file=<id>: the file itself, to preview or download in Studio.
    if (url.searchParams.get('file')) {
      return await withSql(env, (sql) =>
        getAppFile(sql, user, url.searchParams.get('slug'), url.searchParams.get('env'), url.searchParams.get('file')),
      );
    }

    const state = await withSql(env, (sql) =>
      getAppAdmin(
        sql,
        user,
        url.searchParams.get('slug'),
        url.searchParams.get('env'),
        url.searchParams.get('collection'),
        Math.max(0, Number(url.searchParams.get('offset')) || 0),
        String(env.APP_FILES_QUOTA_MB ?? ''),
      ),
    );

    return Response.json(state, { headers: noStore });
  } catch (error) {
    if (error instanceof AppError) {
      return Response.json({ error: error.message }, { status: error.status, headers: noStore });
    }

    throw error;
  }
}
