import type { LoaderFunctionArgs } from 'react-router';
import { cloudHealth } from '~/lib/.server/cloud-readiness';
import { emailConfigured } from '~/lib/.server/email/transport';
import { getTeamEnv } from '~/lib/.server/team/sql';

/*
 * Liveness: always 200. `email` says whether the server can send email (SMTP
 * or Resend set; checked without the network). In Devr Cloud it also says
 * whether the platform's AI key, the Stripe secret key and the webhook secret
 * are set (booleans only).
 */
export const loader = async ({ context }: LoaderFunctionArgs) => {
  const env = getTeamEnv(context) as Record<string, unknown>;
  const cloud = cloudHealth(env);

  return Response.json({
    status: 'healthy',
    product: 'devr',
    timestamp: new Date().toISOString(),
    email: emailConfigured(env),
    ...(cloud ? { cloud } : {}),
  });
};
