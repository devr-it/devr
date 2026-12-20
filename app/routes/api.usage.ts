import { usageUnits } from '@devr/cloud/usage-units';
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { saveBudgets, savePersonLimits } from '~/lib/.server/team/ai-usage';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { loadRows, scopedQuery, usageAnalytics } from '~/lib/.server/team/usage-analytics';
import { unitsForCost } from '~/lib/.server/team/usage-units';
import { editionName } from '~/lib/edition';
import type { AiBudgets } from '~/lib/team/ai-usage';
import { isAdminRole } from '~/lib/team/roles';
import { analyticsCsv, parseAnalyticsQuery, rowsWithoutModels, withoutModels } from '~/lib/team/usage-analytics';
import { analyticsInUnits, budgetsInUnits, limitsFromUnits } from '~/lib/team/usage-units';

/*
 * AI usage (Settings → Usage):
 *   GET  /api/usage?range&from&to&source&person&provider&model  → analytics for the range
 *   GET  /api/usage?...&format=csv                              → the same rows as a CSV file
 *   POST /api/usage {op:'budgets', budgets}                     → organization limits (admins)
 *   POST /api/usage {op:'person-limits', userId, limits}        → one person's limits (admins)
 *
 * Admins and the owner see everyone; other people see only their own use.
 * Only token counts and dollars are stored; never prompts. On Devr Cloud every amount here,
 * read or sent, is in the edition's units, never the provider's dollars.
 */

const NO_STORE = { 'Cache-Control': 'no-store' };

function signedIn(context: LoaderFunctionArgs['context']) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return { response: Response.json({ error: 'Sign in required' }, { status: 401, headers: NO_STORE }) };
  }

  return { env, user };
}

function fail(error: unknown) {
  console.error('Usage API failed', error instanceof Error ? error.message : error);
  return Response.json({ error: 'Something went wrong. Try again.' }, { status: 500, headers: NO_STORE });
}

export async function loader({ request, context }: LoaderFunctionArgs) {
  const checked = signedIn(context);

  if ('response' in checked) {
    return checked.response;
  }

  const url = new URL(request.url);

  // Devr Cloud picks the AI for its customers: no service or model in what they see, or filter by.
  const platformPicks = editionName(checked.env) === 'cloud';
  const asked = parseAnalyticsQuery(url.searchParams);
  const query = platformPicks ? { ...asked, provider: '', model: '' } : asked;

  try {
    const units = await unitsForCost(checked.env);

    if (url.searchParams.get('format') === 'csv') {
      const rows = await withSql(checked.env, (sql) => loadRows(sql, scopedQuery(checked.user, query)));

      return new Response(analyticsCsv(platformPicks ? rowsWithoutModels(rows) : rows, units, usageUnits?.words.unit), {
        headers: {
          ...NO_STORE,
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="ai-usage-${query.from}-to-${query.to}.csv"`,
        },
      });
    }

    const view = await withSql(checked.env, (sql) => usageAnalytics(sql, checked.user, query));

    const shown = platformPicks ? withoutModels(view) : view;

    return Response.json(units ? analyticsInUnits(shown, units) : shown, { headers: NO_STORE });
  } catch (error) {
    return fail(error);
  }
}

export async function action({ request, context }: ActionFunctionArgs) {
  const checked = signedIn(context);

  if ('response' in checked) {
    return checked.response;
  }

  if (!isAdminRole(checked.user.role)) {
    return Response.json({ error: 'Only admins can change spending limits.' }, { status: 403, headers: NO_STORE });
  }

  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405, headers: NO_STORE });
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;

  if (!body || typeof body !== 'object' || (body.op !== 'budgets' && body.op !== 'person-limits')) {
    return Response.json({ error: 'Malformed request.' }, { status: 400, headers: NO_STORE });
  }

  try {
    const meta = requestMeta(request);
    const units = await unitsForCost(checked.env);
    const asked = body.op === 'budgets' ? body.budgets : body.limits;
    const limits = units ? limitsFromUnits(asked, units) : asked;

    if (limits === null && units) {
      return Response.json({ ok: false, error: usageUnits?.words.limitError }, { status: 400, headers: NO_STORE });
    }

    const result = await withSql<{ ok: boolean; budgets?: AiBudgets }>(checked.env, (sql) =>
      body.op === 'budgets'
        ? saveBudgets(sql, checked.user, limits, meta)
        : savePersonLimits(sql, checked.user, body.userId, limits, meta),
    );

    if (units && result.ok) {
      // Only the organization's limits come back to the form; a person's own are read again with the page.
      return Response.json(
        { ok: true, ...(result.budgets ? { budgets: budgetsInUnits(result.budgets, units) } : {}) },
        { headers: NO_STORE },
      );
    }

    return Response.json(result, { status: result.ok ? 200 : 400, headers: NO_STORE });
  } catch (error) {
    return fail(error);
  }
}
