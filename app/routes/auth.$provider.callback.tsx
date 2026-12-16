import { data, redirect, useLoaderData } from 'react-router';
import type { HeadersFunction, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { AuthCard, FormError } from '~/components/team/TeamShell';
import { emailBaseUrl, mailContext } from '~/lib/.server/email';
import { sendWelcome } from '~/lib/.server/email/account-mail';
import { sessionCookie } from '~/lib/.server/team/auth';
import {
  callbackUrl,
  clearFlowCookie,
  fetchIdentity,
  OAuthError,
  oauthClient,
  openFlow,
  readFlowCookie,
  stateMatches,
  type OAuthFlow,
} from '~/lib/.server/team/oauth';
import { completeOAuthSignIn, flowSecret, oauthThrottled, recordOAuthFailure } from '~/lib/.server/team/oauth-signin';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured, withSystem } from '~/lib/.server/team/sql';
import { inOrg } from '~/lib/.server/team/tenant';
import { editionName } from '~/lib/edition';
import { isOAuthProvider, OAUTH_PROVIDER_LABELS } from '~/lib/team/oauth';

/*
 * GET /auth/:provider/callback: the provider sends the browser back here.
 * Checks the signed flow cookie and state, gets the verified email from the
 * provider, then signs in, accepts the invitation, or explains why not.
 */

export const meta: MetaFunction = () => [{ title: 'Signing in · Devr' }, { name: 'robots', content: 'noindex' }];

export const headers: HeadersFunction = ({ loaderHeaders }) => loaderHeaders;

const EXPIRED = 'This sign-in expired or was started in another browser. Start again from the sign-in page.';

function backLink(flow: OAuthFlow | null): string {
  if (flow?.invite) {
    return `/invite/${encodeURIComponent(flow.invite)}`;
  }

  return flow && flow.returnTo !== '/' ? `/login?next=${encodeURIComponent(flow.returnTo)}` : '/login';
}

export async function loader({ request, params, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  const provider = params.provider;
  const client = isOAuthProvider(provider) ? oauthClient(env, provider) : null;

  if (!isOAuthProvider(provider) || !client) {
    throw new Response('Not found', { status: 404 });
  }

  const label = OAUTH_PROVIDER_LABELS[provider];
  const meta = requestMeta(request);
  const url = new URL(request.url);
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  headers.append('Set-Cookie', clearFlowCookie(request));

  const fail = async (error: string, flow: OAuthFlow | null, status = 400, counted = true) => {
    if (counted) {
      await withSystem(env, 'auth.oauth', (sql) => recordOAuthFailure(sql, meta.ip)).catch(() => undefined);

      // Slow down guessing a little, as the password form does.
      await new Promise((resolve) => setTimeout(resolve, 400));
    }

    return data({ error, label, back: backLink(flow) }, { status, headers });
  };

  // Nobody is known yet: throttling is across Devr (system path).
  const { throttled, secret } = await withSystem(env, 'auth.oauth', async (sql) => ({
    throttled: await oauthThrottled(sql, meta.ip),
    secret: await flowSecret(sql),
  }));

  if (throttled) {
    return fail('Too many sign-in attempts. Wait 15 minutes and try again.', null, 429, false);
  }

  const flow = await openFlow(secret, readFlowCookie(request));

  if (!flow || flow.provider !== provider) {
    return fail(EXPIRED, null);
  }

  // The person pressed Cancel at the provider (or it refused): nothing to count.
  if (url.searchParams.get('error')) {
    return fail(`Sign-in with ${label} was cancelled.`, flow, 400, false);
  }

  const code = url.searchParams.get('code');

  if (!stateMatches(flow, url.searchParams.get('state')) || !code || code.length > 2048) {
    return fail(EXPIRED, flow);
  }

  let identity;

  try {
    identity = await fetchIdentity(env, client, flow, code, callbackUrl(env, request, provider));
  } catch (error) {
    if (error instanceof OAuthError) {
      console.warn(`Sign-in with ${label} failed:`, error.detail ?? error.message);
      return fail(error.message, flow);
    }

    console.error(`Sign-in with ${label} failed`, error);

    return fail(`${label} could not be reached. Try again in a moment.`, flow, 502, false);
  }

  // "signup" counts only where anyone may sign up (Devr Cloud); elsewhere it is a sign-in.
  const result = await completeOAuthSignIn(env, identity, flow.invite, meta, {
    intent: flow.intent,
    signupOpen: editionName(env) === 'cloud',
  });

  if (!result.ok) {
    if (result.reason !== 'throttled') {
      await new Promise((resolve) => setTimeout(resolve, 400));
    }

    return data(
      { error: result.error, label, back: backLink(flow) },
      { status: result.reason === 'throttled' ? 429 : 403, headers },
    );
  }

  if (result.joined) {
    const joined = result.joined;

    // Queued in the organization the person joined or created.
    await inOrg(result.orgId, () =>
      sendWelcome(mailContext(context), joined, emailBaseUrl(env as Record<string, unknown>, request)),
    );
  }

  headers.append('Set-Cookie', sessionCookie(request, result.sessionToken));

  return redirect(result.joined ? '/' : flow.returnTo, { headers });
}

export default function ProviderCallbackRoute() {
  const { error, label, back } = useLoaderData<typeof loader>();

  return (
    <AuthCard title="Couldn’t sign you in" subtitle={`With ${label}`}>
      <FormError message={error} />
      <a href={back} className="inline-block text-sm text-accent-500 hover:underline">
        Back to sign in
      </a>
    </AuthCard>
  );
}
