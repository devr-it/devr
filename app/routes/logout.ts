import { redirect } from 'react-router';
import type { ActionFunctionArgs } from 'react-router';
import { clearSessionCookies, destroySession } from '~/lib/.server/team/auth';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';

// POST only, so a link or image on another page cannot sign someone out.
export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);

  if (isTeamModeConfigured(env)) {
    await destroySession(env, request, requestMeta(request)).catch((error) => console.error('Sign-out failed', error));
  }

  return redirect('/login', { headers: clearSessionCookies(request) });
}

export function loader() {
  return redirect('/');
}
