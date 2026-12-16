import { SignupPage, type SignupPageProps } from '@devr/cloud/signup-ui';
import { data, redirect, useActionData, useLoaderData, useSearchParams } from 'react-router';
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { safeNext } from '~/components/team/TeamShell';
import { getEdition } from '~/lib/.server/edition';
import { getUserFromRequest } from '~/lib/.server/team/auth';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import type { OAuthProvider } from '~/lib/team/oauth';

/*
 * /signup (Devr Cloud only; docs/sign-in.md, docs/organizations.md): Continue
 * with Google / GitHub, or name, email and password. Every signup creates a new
 * organization the person owns. The work is the edition's (app/cloud/.server/
 * signup.ts); Community, and a server without team mode, answer 404.
 */

export const meta: MetaFunction = () => [{ title: 'Sign up · Devr' }];

const notFound = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });

async function signupEdition(context: LoaderFunctionArgs['context']) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return null;
  }

  const edition = await getEdition(env as Record<string, unknown>);

  return edition.openSignup ? { env, edition } : null;
}

export async function loader({ request, context }: LoaderFunctionArgs) {
  const found = await signupEdition(context);

  if (!found || !SignupPage) {
    throw notFound();
  }

  if (await getUserFromRequest(found.env, request).catch(() => null)) {
    return redirect(safeNext(new URL(request.url).searchParams.get('next')));
  }

  const response = await found.edition.handleSignup('page', {
    request,
    env: found.env as Record<string, unknown>,
    user: null,
  });

  const body = (await response.json()) as { providers?: OAuthProvider[] };

  return { providers: body.providers ?? [] };
}

export async function action({ request, context }: ActionFunctionArgs) {
  const found = await signupEdition(context);

  if (!found) {
    throw notFound();
  }

  const ctx = context.cloudflare?.ctx;

  const response = await found.edition.handleSignup('email', {
    request,
    env: found.env as Record<string, unknown>,
    user: null,
    waitUntil: ctx ? (promise) => ctx.waitUntil(promise) : undefined,
  });

  // Signed up: the edition's redirect carries the session cookie.
  if (response.status >= 300 && response.status < 400) {
    return response;
  }

  return data(await response.json(), { status: response.status });
}

export default function SignupRoute() {
  const { providers } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>() as SignupPageProps['result'];
  const [searchParams] = useSearchParams();

  if (!SignupPage) {
    return null;
  }

  return <SignupPage providers={providers} next={safeNext(searchParams.get('next'))} result={result ?? null} />;
}
