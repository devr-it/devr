import { data, useLoaderData } from 'react-router';
import type { HeadersFunction, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { BrandGlyph } from '~/components/team/StudioMark';
import { useCloudEdition } from '~/components/team/StudioRail';
import { getSharePage, publicAppOrg } from '~/lib/.server/team/sharing';
import { getTeamEnv, isTeamModeConfigured, withOrg } from '~/lib/.server/team/sql';
import { publicOrigin } from '~/lib/.server/web/public-origin';
import { BRAND } from '~/lib/brand';
import { shareMeta } from '~/lib/team/share-meta';

/*
 * /share/<token>: a read-only link to an app's Dev version. The page unfurls
 * with the app's name, summary and card in Slack, X or LinkedIn, then shows
 * the running app under a thin bar. It never gives access to the project, and
 * "Stop sharing" in the Studio ends the link.
 */

export async function loader({ request, params, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    throw data('Not found', { status: 404 });
  }

  // The share token names the app (and so its organization); the page is read in that organization.
  const orgId = await publicAppOrg(env, { token: params.token ?? '' });
  const app = orgId ? await withOrg(env, orgId, (sql) => getSharePage(sql, env, params.token)) : null;

  if (!app) {
    throw data('This link has expired or was turned off.', { status: 404 });
  }

  return { app, token: params.token as string, origin: publicOrigin(request) };
}

export const headers: HeadersFunction = () => ({
  'Cache-Control': 'private, no-store',
  'X-Robots-Tag': 'noindex',
  'Referrer-Policy': 'no-referrer',
});

export const meta: MetaFunction<typeof loader> = ({ loaderData }) => {
  if (!loaderData) {
    return [{ title: `Link not found · ${BRAND.name}` }];
  }

  const { app, origin, token } = loaderData;

  return shareMeta({
    origin,
    url: `${origin}/share/${token}`,
    title: app.name,
    description: app.summary || `${app.name}, built with ${BRAND.name}.`,
    cardPath: `/api/og/share/${token}.svg`,
    noindex: true,
  });
};

export default function SharePage() {
  const { app } = useLoaderData<typeof loader>();
  const cloud = useCloudEdition();

  return (
    <div className="flex h-full w-full flex-col bg-devr-elements-background-depth-1 text-devr-elements-textPrimary">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-3 sm:px-4">
        <a href="/welcome" aria-label={`Made with ${BRAND.name}`} className="shrink-0">
          <BrandGlyph className="h-7 w-7" />
        </a>
        <div className="min-w-0">
          <h1 className="truncate text-[14px] font-semibold leading-tight">{app.name}</h1>
          <p className="truncate text-[11.5px] leading-tight text-devr-elements-textTertiary">
            Preview (Dev version){app.author ? ` · by ${app.author}` : ''}
          </p>
        </div>
        <nav aria-label="Share" className="ml-auto flex shrink-0 items-center gap-2">
          {app.remixable ? (
            <a
              href={`/remix/${app.slug}`}
              className="hidden h-8 items-center gap-1 rounded-full border border-devr-elements-borderColor px-3 text-[12.5px] font-medium hover:bg-devr-elements-background-depth-3 sm:inline-flex"
            >
              <span className="i-ph:git-fork" aria-hidden="true" /> Remix
            </a>
          ) : null}
          {app.previewUrl ? (
            <a
              href={app.previewUrl}
              target="_blank"
              rel="noopener"
              className="inline-flex h-8 items-center gap-1 rounded-full border border-devr-elements-borderColor px-3 text-[12.5px] font-medium hover:bg-devr-elements-background-depth-3"
            >
              Open <span className="i-ph:arrow-up-right" aria-hidden="true" />
              <span className="sr-only">in a new tab</span>
            </a>
          ) : null}
          <a
            href="/welcome"
            className="inline-flex h-8 items-center rounded-full bg-accent-500 px-3 text-[12.5px] font-medium text-onaccent hover:bg-accent-600"
          >
            Made with {BRAND.name}
          </a>
        </nav>
      </header>
      {app.previewUrl ? (
        <iframe
          src={app.previewUrl}
          title={app.name}
          className="min-h-0 w-full flex-1 border-0 bg-white"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
        />
      ) : (
        <main className="flex flex-1 items-center justify-center p-8 text-center">
          <p className="max-w-sm text-[14px] text-devr-elements-textSecondary">
            {cloud
              ? 'This app can’t be shown right now. Try again later.'
              : 'This app’s address isn’t set up on this server yet, so it can’t be shown here.'}
          </p>
        </main>
      )}
    </div>
  );
}
