import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { emailBaseUrl, mailContext } from '~/lib/.server/email';
import { sendPasswordChanged } from '~/lib/.server/email/account-mail';
import { changeOwnPassword, listSessions, revokeOtherSessions, revokeSession } from '~/lib/.server/team/auth';
import { MIN_PASSWORD_LENGTH } from '~/lib/.server/team/password';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';

/*
 * Settings → Account: where the signed-in person is signed in, signing those
 * sessions out, and changing their own password. Everyone may use it for their
 * own account only.
 */

const noStore = { 'Cache-Control': 'no-store' };

function signedIn(context: LoaderFunctionArgs['context']) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  return isTeamModeConfigured(env) && user ? { env, user } : null;
}

const SIGN_IN_REQUIRED = () => Response.json({ error: 'Sign in required' }, { status: 401, headers: noStore });

// GET: this person's sessions, newest first with this browser on top, and the password rules.
export async function loader({ request, context }: LoaderFunctionArgs) {
  const session = signedIn(context);

  if (!session) {
    return SIGN_IN_REQUIRED();
  }

  const sessions = await listSessions(session.env, session.user, request);

  return Response.json({ sessions, minPasswordLength: MIN_PASSWORD_LENGTH }, { headers: noStore });
}

/*
 * POST { intent: 'revoke-session', sessionId } | { intent: 'revoke-other-sessions' }
 *    | { intent: 'change-password', currentPassword, newPassword }
 */
export async function action({ request, context }: ActionFunctionArgs) {
  const session = signedIn(context);

  if (!session) {
    return SIGN_IN_REQUIRED();
  }

  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405, headers: { ...noStore, Allow: 'POST' } });
  }

  const { env, user } = session;
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const meta = requestMeta(request);
  const fail = (error: string) => Response.json({ error }, { status: 400, headers: noStore });

  switch (body.intent) {
    case 'revoke-session': {
      const error = await revokeSession(env, user, body.sessionId, meta);
      return error ? fail(error) : Response.json({ notice: 'Session signed out.' }, { headers: noStore });
    }
    case 'revoke-other-sessions': {
      const count = await revokeOtherSessions(env, user, request, meta);
      const notice = count === 1 ? 'Signed out 1 other session.' : `Signed out ${count} other sessions.`;

      return Response.json({ notice }, { headers: noStore });
    }
    case 'change-password': {
      const error = await changeOwnPassword(env, user, body.currentPassword, body.newPassword, request, meta);

      if (error) {
        return fail(error);
      }

      await sendPasswordChanged(mailContext(context), user, emailBaseUrl(env as Record<string, unknown>, request));

      return Response.json({ notice: 'Password changed. Your other sessions were signed out.' }, { headers: noStore });
    }
    default:
      return fail('Unknown action.');
  }
}
