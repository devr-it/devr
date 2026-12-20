import type { ActionFunctionArgs } from 'react-router';
import { testConnectionService } from '~/lib/.server/connections/config';
import { createRateLimiter, isTestableKey, testKey } from '~/lib/.server/team/key-test';
import { clientIp, requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import { effectiveKey, platformAiOnly, removeWorkspaceKey, saveWorkspaceKey } from '~/lib/.server/team/workspace-keys';
import { isAdminRole } from '~/lib/team/roles';
import { isWorkspaceKeyName, type WorkspaceKeyActionResult } from '~/lib/team/workspace-keys';

/*
 * Save, remove and test workspace keys (admins only). Answers are messages for
 * people; stored values never leave the server.
 */

// Per admin and per network: a person clicking "Test" a few times is fine; a script is not.
const perUser = createRateLimiter({ limit: 10, windowMs: 60_000 });
const perIp = createRateLimiter({ limit: 30, windowMs: 60_000 });

/*
 * Always 200 with ok: false for refusals: the setup pages call this through a
 * React Router fetcher, which would treat an error status as a crashed page
 * instead of a message to show.
 */
const json = (body: WorkspaceKeyActionResult) => Response.json(body, { headers: { 'Cache-Control': 'no-store' } });

export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;
  const form = await request.formData();
  const intentInput = form.get('intent');
  const intent = intentInput === 'remove' || intentInput === 'test' ? intentInput : 'save';
  const name = String(form.get('name') ?? '');

  if (!isTeamModeConfigured(env) || !user || !isAdminRole(user.role)) {
    return json({ ok: false, intent, name, message: 'Only admins can change workspace keys.' });
  }

  // Devr Cloud runs AI, hosting, email and connections on the platform's own accounts: no keys to set.
  if (platformAiOnly(env as Record<string, unknown>)) {
    return json({ ok: false, intent, name, message: 'Devr runs this for you; there is nothing to set up.' });
  }

  if (!isWorkspaceKeyName(name)) {
    return json({ ok: false, intent, name, message: 'Unknown key.' });
  }

  const meta = requestMeta(request);

  if (intent === 'test') {
    if (!perUser.take(user.id) || !perIp.take(clientIp(request))) {
      return json({ ok: false, intent, name, message: 'That’s a lot of tests in a row. Wait a minute and try again.' });
    }

    // Nango: the address and the secret key are tested together.
    if (name === 'NANGO_SERVER_URL' || name === 'NANGO_SECRET_KEY') {
      const typed = String(form.get('value') ?? '').trim();

      const result = await testConnectionService({
        serverUrl: (name === 'NANGO_SERVER_URL' && typed) || (await effectiveKey(env, 'NANGO_SERVER_URL')),
        secretKey: (name === 'NANGO_SECRET_KEY' && typed) || (await effectiveKey(env, 'NANGO_SECRET_KEY')),
      });

      return json({ ok: result.ok, intent, name, message: result.message });
    }

    if (!isTestableKey(name)) {
      return json({ ok: false, intent, name, message: 'This one can’t be tested from here.' });
    }

    const typed = String(form.get('value') ?? '').trim();
    const key = typed || (await effectiveKey(env, name));
    const result = await testKey(name, key);

    return json({ ok: result.ok, intent, name, message: result.message });
  }

  if (intent === 'remove') {
    const result = await removeWorkspaceKey(env, user, name, meta);
    return json(
      result.ok ? { ok: true, intent, name, message: 'Removed.' } : { ok: false, intent, name, message: result.error },
    );
  }

  const result = await saveWorkspaceKey(env, user, name, form.get('value'), meta);

  return json(
    result.ok ? { ok: true, intent, name, message: 'Saved.' } : { ok: false, intent, name, message: result.error },
  );
}

export function loader() {
  return new Response('Method not allowed', { status: 405 });
}
