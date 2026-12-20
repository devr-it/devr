import type { ActionFunctionArgs } from 'react-router';
import { readJsonBody } from '~/lib/.server/api/read-body';
import { fetchSkillPack, SkillPackError } from '~/lib/.server/team/skill-pack';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import { checkRateLimit } from '~/lib/security';

/*
 * POST /api/hub/skill-pack { source: "owner/repo" | "owner/repo#branch" | github.com link }
 *   → { skills, label, license, source }
 *
 * Reads a public GitHub repository's SKILL.md skills for the import preview.
 * Same access as the rest of the Hub: anyone signed in may look; saving goes
 * through POST /api/hub { op: 'import' }, with its own permission checks.
 * Solo mode (no team database) has no sign-in, so there each address may read
 * a limited number of packs (the rate limiter's /api/hub/skill-pack rule) and
 * the browser saves the skills itself. Either way the download is the same:
 * codeload.github.com only, with the size and time limits of fetchSkillPack.
 */

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);

  if (isTeamModeConfigured(env)) {
    if (!context.teamUser) {
      return Response.json({ error: 'Sign in required' }, { status: 401, headers: NO_STORE });
    }
  } else {
    const limit = checkRateLimit(request, '/api/hub/skill-pack', context);

    if (limit.unavailable) {
      return Response.json(
        { error: 'Skill packs are unavailable: this server cannot identify callers.' },
        { status: 503, headers: NO_STORE },
      );
    }

    if (!limit.allowed) {
      const seconds = Math.max(1, Math.ceil(((limit.resetTime ?? Date.now()) - Date.now()) / 1000));

      return Response.json(
        { error: `Too many skill packs read from this address. Try again in ${Math.ceil(seconds / 60)} min.` },
        { status: 429, headers: { ...NO_STORE, 'Retry-After': String(seconds) } },
      );
    }
  }

  let body: { source?: unknown };

  try {
    body = (await readJsonBody(request, { maxBytes: 4 * 1024 })) as { source?: unknown };
  } catch {
    return Response.json({ error: 'Malformed request.' }, { status: 400, headers: NO_STORE });
  }

  try {
    const pack = await fetchSkillPack(typeof body?.source === 'string' ? body.source : '');
    return Response.json(pack, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof SkillPackError) {
      return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE });
    }

    console.error('Skill pack failed', error);

    return Response.json(
      { error: 'That repository could not be read. Try again.' },
      { status: 500, headers: NO_STORE },
    );
  }
}
