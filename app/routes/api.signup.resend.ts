import type { ActionFunctionArgs } from 'react-router';
import { getEdition } from '~/lib/.server/edition';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';

/*
 * POST /api/signup/resend: a new confirmation link for the signed-in person
 * (Devr Cloud; the banner's "Send a new link"). Community: 404.
 */

export async function loader() {
  return new Response('Not found', { status: 404 });
}

export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;
  const edition = isTeamModeConfigured(env) ? await getEdition(env as Record<string, unknown>) : null;

  if (!edition?.openSignup) {
    return Response.json({ error: 'Not found' }, { status: 404 });
  }

  const ctx = context.cloudflare?.ctx;

  return edition.handleSignup('resend', {
    request,
    env: env as Record<string, unknown>,
    user: user ? { id: user.id, role: user.role, email: user.email, name: user.name, orgId: user.orgId } : null,
    waitUntil: ctx ? (promise) => ctx.waitUntil(promise) : undefined,
  });
}
