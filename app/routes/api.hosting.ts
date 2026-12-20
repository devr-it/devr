import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import {
  hostingSettingsView,
  platformRunsHosting,
  saveHostingSettings,
  testHostingConnection,
} from '~/lib/.server/hosting/service';
import { sqlHostingStore } from '~/lib/.server/infra/hosting-store';
import { AppError } from '~/lib/.server/team/apps';
import { createRateLimiter } from '~/lib/.server/team/key-test';
import { clientIp, requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { isAdminRole } from '~/lib/team/roles';

/*
 * "Where your apps go" for admins:
 *   GET  /api/hosting                                  → default stack, connections, GitHub code settings
 *   POST /api/hosting {op:'save', choice?, stack?, github?} → Pick for me or a fixed default, and/or where code goes
 *   POST /api/hosting {op:'test', connection, secrets?, github?} → Test connection (read-only calls, rate-limited)
 *
 * Members get 403: only admins change where apps go. Keys are saved through
 * /api/workspace-keys; nothing here ever returns one.
 */

const NO_STORE = { 'Cache-Control': 'no-store' };

// Same limits as testing a workspace key: fine for a person, not for a script.
const perUser = createRateLimiter({ limit: 10, windowMs: 60_000 });
const perIp = createRateLimiter({ limit: 30, windowMs: 60_000 });

function fail(error: unknown) {
  if (error instanceof AppError) {
    return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE });
  }

  console.error('Hosting API failed', error instanceof Error ? error.message : error);

  return Response.json({ error: 'Something went wrong. Try again.' }, { status: 500, headers: NO_STORE });
}

function adminOnly(context: LoaderFunctionArgs['context']) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return { response: Response.json({ error: 'Sign in required' }, { status: 401, headers: NO_STORE }) };
  }

  if (!isAdminRole(user.role)) {
    return {
      response: Response.json({ error: 'Only admins can change where apps go.' }, { status: 403, headers: NO_STORE }),
    };
  }

  // Devr Cloud hosts apps on the platform's own accounts: there is nothing here to see or set.
  if (platformRunsHosting(env as Record<string, unknown>)) {
    return { response: Response.json({ error: 'Not found' }, { status: 404, headers: NO_STORE }) };
  }

  return { env, user };
}

export async function loader({ context }: LoaderFunctionArgs) {
  const checked = adminOnly(context);

  if ('response' in checked) {
    return checked.response;
  }

  try {
    const view = await withSql(checked.env, (sql) => hostingSettingsView(sqlHostingStore(sql), checked.env));
    return Response.json(view, { headers: NO_STORE });
  } catch (error) {
    return fail(error);
  }
}

export async function action({ request, context }: ActionFunctionArgs) {
  const checked = adminOnly(context);

  if ('response' in checked) {
    return checked.response;
  }

  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405, headers: NO_STORE });
  }

  const { env, user } = checked;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;

  if (!body || typeof body !== 'object') {
    return Response.json({ error: 'Malformed request.' }, { status: 400, headers: NO_STORE });
  }

  try {
    if (body.op === 'test') {
      if (!perUser.take(user.id) || !perIp.take(clientIp(request))) {
        return Response.json(
          { ok: false, message: 'That’s a lot of tests in a row. Wait a minute and try again.', checks: [] },
          { status: 429, headers: NO_STORE },
        );
      }

      const result = await testHostingConnection(env, user, body.connection, {
        secrets: body.secrets,
        github: body.github,
      });

      return Response.json(result, { headers: NO_STORE });
    }

    if (body.op === 'save') {
      const result = await withSql(env, (sql) =>
        saveHostingSettings(
          sql,
          sqlHostingStore(sql),
          env,
          user,
          { stack: body.stack, github: body.github, choice: body.choice },
          requestMeta(request),
        ),
      );

      return Response.json(result, { status: result.ok ? 200 : 400, headers: NO_STORE });
    }

    return Response.json({ error: 'Unknown operation.' }, { status: 400, headers: NO_STORE });
  } catch (error) {
    return fail(error);
  }
}
