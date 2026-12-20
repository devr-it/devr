import { redirect } from 'react-router';
import type { LoaderFunctionArgs } from 'react-router';
import { getInvite } from '~/lib/.server/team/auth';
import {
  authorizeUrl,
  callbackUrl,
  flowCookie,
  newFlow,
  oauthClient,
  pkceChallenge,
  sealFlow,
} from '~/lib/.server/team/oauth';
import { flowSecret } from '~/lib/.server/team/oauth-signin';
import { getTeamEnv, isTeamModeConfigured, withSystem } from '~/lib/.server/team/sql';
import { editionName } from '~/lib/edition';
import { isOAuthProvider, safeReturnPath } from '~/lib/team/oauth';

/*
 * GET /auth/:provider?next=/path[&invite=<token>]: starts "Continue with Google / GitHub".
 * Sets the short-lived signed flow cookie and sends the browser to the provider.
 */

const noStore = { 'Cache-Control': 'no-store' };

export async function loader({ request, params, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  const provider = params.provider;
  const client = isOAuthProvider(provider) ? oauthClient(env, provider) : null;

  if (!isOAuthProvider(provider) || !client) {
    return new Response('Not found', { status: 404, headers: noStore });
  }

  const url = new URL(request.url);
  const invite = url.searchParams.get('invite');

  // An invitation that is no longer valid: its page says so.
  if (invite !== null && !(await getInvite(env, invite).catch(() => null))) {
    return redirect(`/invite/${encodeURIComponent(invite)}`, { headers: noStore });
  }

  const asked = url.searchParams.get('intent');

  // An owner with no password confirms it is them before handing over ownership (Team → Organization).
  if (asked === 'confirm' && !context.teamUser) {
    return redirect(`/login?next=${encodeURIComponent(safeReturnPath(url.searchParams.get('next')))}`, {
      headers: noStore,
    });
  }

  // From /signup (Devr Cloud only): a new organization when the email has no account yet.
  const signup = asked === 'signup' && editionName(env) === 'cloud' && !invite;
  const intent = asked === 'confirm' || signup ? asked : null;

  const flow = newFlow(provider, {
    returnTo: url.searchParams.get('next'),
    invite: asked === 'confirm' ? null : invite,
    intent,
  });

  const secret = await withSystem(env, 'auth.oauth', flowSecret);

  const target = authorizeUrl(
    env,
    client,
    flow,
    callbackUrl(env, request, provider),
    await pkceChallenge(flow.verifier),
  );

  return redirect(target, {
    headers: { ...noStore, 'Set-Cookie': flowCookie(request, await sealFlow(secret, flow)) },
  });
}
