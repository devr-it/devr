import type { LoaderFunctionArgs } from 'react-router';
import { ogCardFor, publicAppOrg } from '~/lib/.server/team/sharing';
import { getTeamEnv, isTeamModeConfigured, withOrg } from '~/lib/.server/team/sql';
import { BRAND } from '~/lib/brand';
import { ogCardSvg } from '~/lib/team/viral';

/*
 * Share cards: GET /api/og/app/<slug>.svg (remixable apps) and
 * /api/og/share/<token>.svg (share links). A 1200×630 SVG drawn on the server
 * with no native image library, so it runs in the worker runtime. Sites that
 * only accept PNG previews get the static /og-card.png the pages list first.
 * Unknown or private apps get the plain Devr card, never a 404 that
 * would tell someone a private slug exists.
 */

const HEADERS = {
  'Content-Type': 'image/svg+xml; charset=utf-8',
  'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
};

export async function loader({ params, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const key = (params.key ?? '').replace(/\.svg$/, '');
  const fallback = ogCardSvg({ name: BRAND.name, summary: BRAND.description, label: BRAND.tagline });

  if (!isTeamModeConfigured(env)) {
    return new Response(fallback, { headers: HEADERS });
  }

  try {
    const orgId =
      params.kind === 'share'
        ? await publicAppOrg(env, { token: key })
        : params.kind === 'app'
          ? await publicAppOrg(env, { slug: key, remixableOnly: true })
          : null;

    const app = orgId ? await withOrg(env, orgId, (sql) => ogCardFor(sql, env, params.kind, key)) : null;

    return new Response(app ? ogCardSvg({ name: app.name, summary: app.summary }) : fallback, { headers: HEADERS });
  } catch (error) {
    console.error('Share card failed', error);
    return new Response(fallback, { headers: HEADERS });
  }
}
