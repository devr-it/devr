import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { createRateLimiter } from '~/lib/.server/team/key-test';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { buildTimingReport, recordBuildTiming, SUMMARY_DAYS } from '~/lib/.server/team/telemetry';
import { buildTimingSchema } from '~/lib/team/build-timing';
import { isAdminRole } from '~/lib/team/roles';

/*
 * Build speed, team mode only:
 *   POST /api/telemetry {firstFileMs, previewMs, doneMs, firstBuild} → store one build's timings (numbers only)
 *   GET  /api/telemetry                                              → median and p90 per timing (admins)
 */

const NO_STORE = { 'Cache-Control': 'no-store' };

// A person finishes a few builds an hour; this only stops a runaway script.
const perUser = createRateLimiter({ limit: 30, windowMs: 60_000 });

export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    // Nothing is recorded outside team mode.
    return new Response(null, { status: 204, headers: NO_STORE });
  }

  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405, headers: NO_STORE });
  }

  const parsed = buildTimingSchema.safeParse(await request.json().catch(() => null));

  if (!parsed.success) {
    return Response.json({ error: 'Malformed timing.' }, { status: 400, headers: NO_STORE });
  }

  if (!perUser.take(user.id)) {
    return Response.json({ error: 'Too many timings.' }, { status: 429, headers: NO_STORE });
  }

  try {
    await withSql(env, (sql) => recordBuildTiming(sql, parsed.data));
    return new Response(null, { status: 204, headers: NO_STORE });
  } catch (error) {
    console.error('Could not record a build timing', error instanceof Error ? error.message : error);
    return Response.json({ error: 'Could not record the timing.' }, { status: 500, headers: NO_STORE });
  }
}

export async function loader({ context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: NO_STORE });
  }

  if (!isAdminRole(user.role)) {
    return Response.json({ error: 'Only admins can see build speed.' }, { status: 403, headers: NO_STORE });
  }

  try {
    const report = await withSql(env, (sql) => buildTimingReport(sql));
    return Response.json({ days: SUMMARY_DAYS, report }, { headers: NO_STORE });
  } catch (error) {
    console.error('Could not read build timings', error instanceof Error ? error.message : error);
    return Response.json({ error: 'Could not read build speed.' }, { status: 500, headers: NO_STORE });
  }
}
