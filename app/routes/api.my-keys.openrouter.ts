import type { LoaderFunctionArgs } from 'react-router';
import { getEdition } from '~/lib/.server/edition';
import { saveMemberKey } from '~/lib/.server/team/member-keys';
import {
  openRouterAuthUrl,
  pkcePair,
  randomToken,
  readFlowCookie,
  flowCookie,
  clearFlowCookie,
} from '~/lib/.server/team/openrouter-connect';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';

/*
 * "Sign in with OpenRouter" (OAuth with PKCE): the person approves on OpenRouter and comes back
 * with a key of their own, saved like a pasted one. The verifier and state stay in a short-lived,
 * HttpOnly cookie bound to the signed-in person; they never appear in a URL.
 */

const PATH = '/api/my-keys/openrouter';

const back = (result: string, cookie?: string) =>
  new Response(null, {
    status: 302,
    headers: { Location: `/settings/models?openrouter=${result}`, ...(cookie ? { 'Set-Cookie': cookie } : {}) },
  });

function publicOrigin(request: Request): string {
  const url = new URL(request.url);
  const host = request.headers.get('X-Forwarded-Host')?.split(',')[0].trim() || url.host;
  const proto = request.headers.get('X-Forwarded-Proto')?.split(',')[0].trim() || url.protocol.replace(':', '');

  return `${proto === 'http' ? 'http' : 'https'}://${host}`;
}

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return new Response(null, { status: 302, headers: { Location: '/login' } });
  }

  // Devr Cloud runs on the platform's AI keys: no personal keys to connect.
  if ((await getEdition(env)).platformKeysOnly) {
    return back('unavailable');
  }

  const url = new URL(request.url);
  const origin = publicOrigin(request);
  const secure = origin.startsWith('https://');
  const code = url.searchParams.get('code');

  if (!code) {
    if (url.searchParams.has('error')) {
      return back('cancelled', clearFlowCookie(PATH, secure));
    }

    const { verifier, challenge } = await pkcePair();
    const state = randomToken();

    return new Response(null, {
      status: 302,
      headers: {
        Location: openRouterAuthUrl({ callbackUrl: `${origin}${PATH}`, challenge, state }),
        'Set-Cookie': flowCookie({ state, verifier, userId: user.id }, PATH, secure),
      },
    });
  }

  const flow = readFlowCookie(request.headers.get('Cookie'));

  if (!flow || flow.userId !== user.id || flow.state !== url.searchParams.get('state')) {
    return back('failed', clearFlowCookie(PATH, secure));
  }

  let key = '';

  try {
    const response = await fetch('https://openrouter.ai/api/v1/auth/keys', {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: flow.verifier, code_challenge_method: 'S256' }),
    });

    const body = response.ok ? ((await response.json().catch(() => null)) as { key?: unknown } | null) : null;
    key = typeof body?.key === 'string' ? body.key : '';
  } catch {
    key = '';
  }

  if (!key) {
    return back('failed', clearFlowCookie(PATH, secure));
  }

  const saved = await withSql(env, (sql) => saveMemberKey(sql, env, user, 'OpenRouter', key, requestMeta(request)));

  return back(saved.ok ? 'connected' : 'failed', clearFlowCookie(PATH, secure));
}
