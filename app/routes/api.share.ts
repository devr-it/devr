import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { readJsonBody } from '~/lib/.server/api/read-body';
import { AppError } from '~/lib/.server/team/apps';
import { requestMeta } from '~/lib/.server/team/security';
import {
  getListing,
  getWorkspacePrefs,
  setMadeWithBadge,
  setShareLink,
  ShareError,
  updateListing,
} from '~/lib/.server/team/sharing';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';

/*
 * Share links, remix settings and the badge (team mode):
 *   GET  /api/share?project=<id>               → this project's share link and remix settings
 *   GET  /api/share?prefs=1                    → workspace preferences (the badge)
 *   POST {op:'listing', project, remixable?, category?, summary?}
 *   POST {op:'share' | 'unshare', project}
 *   POST {op:'badge', value}                   → admins: "Made with Devr" on or off
 * Remixing itself happens on the app's public page, /remix/<slug>.
 */

const NO_STORE = { 'Cache-Control': 'no-store' };

function fail(error: unknown) {
  if (error instanceof ShareError || error instanceof AppError) {
    return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE });
  }

  console.error('Share API failed', error);

  return Response.json({ error: 'Something went wrong. Try again.' }, { status: 500, headers: NO_STORE });
}

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: NO_STORE });
  }

  const params = new URL(request.url).searchParams;

  try {
    const body = await withSql(env, async (sql) =>
      params.has('prefs')
        ? getWorkspacePrefs(sql)
        : { listing: await getListing(sql, env, user, params.get('project')) },
    );

    return Response.json(body, { headers: NO_STORE });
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
    body = (await readJsonBody(request, { maxBytes: 16 * 1024 })) as Record<string, unknown>;
  } catch {
    return Response.json({ error: 'Malformed request.' }, { status: 400, headers: NO_STORE });
  }

  const meta = requestMeta(request);

  try {
    const result = await withSql(env, async (sql) => {
      switch (body?.op) {
        case 'listing':
          return { listing: await updateListing(sql, env, user, body.project, body, meta) };
        case 'share':
        case 'unshare':
          return {
            listing: await setShareLink(sql, env, user, body.project, body.op === 'share' ? 'create' : 'revoke', meta),
          };
        case 'badge':
          return setMadeWithBadge(sql, user, body.value, meta);
        default:
          throw new ShareError('Unknown operation.');
      }
    });

    return Response.json(result, { headers: NO_STORE });
  } catch (error) {
    return fail(error);
  }
}
