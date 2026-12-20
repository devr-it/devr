import type { LoaderFunctionArgs } from 'react-router';
import { helpReport } from '~/lib/.server/team/help';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import { publicLinks } from '~/lib/brand';
import { isAdminRole } from '~/lib/team/roles';

/*
 * GET /api/help → the Studio's health for Settings → Help (HelpReport).
 * Everyone signed in gets the parts and which AI services have a key; admins
 * also get connectors, hosting connections and recent server errors. Names and
 * statuses only: never a key, token or connection string. A Devr Cloud customer gets only
 * whether Devr and their published apps answer.
 */

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function loader({ context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (isTeamModeConfigured(env) && !user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: NO_STORE });
  }

  try {
    const report = await helpReport(env, { isAdmin: isAdminRole(user?.role) });

    return Response.json(
      { ...report, sourceUrl: report.cloud ? null : publicLinks(env).source },
      { headers: NO_STORE },
    );
  } catch (error) {
    console.error('Help report failed', error instanceof Error ? error.message : error);
    return Response.json({ error: 'Could not check the Studio. Try again.' }, { status: 500, headers: NO_STORE });
  }
}
