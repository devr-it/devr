import type { LoaderFunctionArgs } from 'react-router';
import { getEdition } from '~/lib/.server/edition';
import { emailConfigured } from '~/lib/.server/email/transport';
import { getTeamEnv } from '~/lib/.server/team/sql';

/*
 * Liveness: always 200. `email` says whether the server can send email (SMTP
 * or Resend set; checked without the network). An edition may add its own
 * `cloud` object with what it needs set (booleans only, never a value).
 */
export const loader = async ({ context }: LoaderFunctionArgs) => {
  const env = getTeamEnv(context) as Record<string, unknown>;
  const cloud = (await getEdition(env)).health(env);

  return Response.json({
    status: 'healthy',
    product: 'devr',
    timestamp: new Date().toISOString(),
    email: emailConfigured(env),
    ...(cloud ? { cloud } : {}),
  });
};
