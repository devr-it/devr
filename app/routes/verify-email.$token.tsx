import { VerifyEmailResult } from '@devr/cloud/signup-ui';
import { useLoaderData } from 'react-router';
import type { HeadersFunction, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { getEdition } from '~/lib/.server/edition';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';

/*
 * /verify-email/:token: the link in a Devr Cloud signup's confirmation email.
 * Works once, for 24 hours (app/cloud/.server/signup.ts). Community: 404.
 */

export const meta: MetaFunction = () => [
  { title: 'Confirm your email · Devr' },
  { name: 'robots', content: 'noindex' },
];

export const headers: HeadersFunction = () => ({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });

type Outcome = 'verified' | 'already' | 'expired' | 'invalid';

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const edition = isTeamModeConfigured(env) ? await getEdition(env as Record<string, unknown>) : null;

  if (!edition?.openSignup || !VerifyEmailResult) {
    throw new Response('Not found', { status: 404 });
  }

  const response = await edition.handleSignup('verify', { request, env: env as Record<string, unknown>, user: null });
  const body = (await response.json().catch(() => ({}))) as { outcome?: Outcome };

  return { outcome: body.outcome ?? 'invalid', signedIn: Boolean(context.teamUser) };
}

export default function VerifyEmailRoute() {
  const { outcome, signedIn } = useLoaderData<typeof loader>();

  return VerifyEmailResult ? <VerifyEmailResult outcome={outcome} signedIn={signedIn} /> : null;
}
