import { data, Form, redirect, useActionData, useLoaderData, useNavigation } from 'react-router';
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { AppPreviewFrame, PublicPageFooter, PublicPageHeader } from '~/components/sharing/PublicPage';
import { requestMeta } from '~/lib/.server/team/security';
import { getRemixPage, publicAppOrg, remixApp, ShareError } from '~/lib/.server/team/sharing';
import { getTeamEnv, isTeamModeConfigured, withOrg } from '~/lib/.server/team/sql';
import { publicOrigin } from '~/lib/.server/web/public-origin';
import { BRAND } from '~/lib/brand';
import { shareMeta } from '~/lib/team/share-meta';

/*
 * /remix/<slug>: the public page of an app its owner made remixable. It shows
 * the app, who made it and a "Remix in Devr" button that copies the app's
 * code (never its data or secrets) into a new project for whoever is signed
 * in to this Studio, crediting the original.
 */

export async function loader({ request, params, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    throw data('Not found', { status: 404 });
  }

  // A remixable app of any organization: found by slug on the system path, then read in its own organization.
  const orgId = await publicAppOrg(env, { slug: params.slug ?? '', remixableOnly: true });
  const app = orgId ? await withOrg(env, orgId, (sql) => getRemixPage(sql, env, params.slug)) : null;

  if (!app) {
    throw data('This app is not available to remix.', { status: 404 });
  }

  return { app, signedIn: Boolean(context.teamUser), origin: publicOrigin(request) };
}

export async function action({ request, params, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;
  const slug = params.slug ?? '';

  if (!user) {
    return redirect(`/login?next=${encodeURIComponent(`/remix/${slug}`)}`);
  }

  try {
    const created = await remixApp(env, user, slug, requestMeta(request));
    return redirect(`/chat/${encodeURIComponent(created.urlId)}`);
  } catch (error) {
    if (error instanceof ShareError) {
      return data({ error: error.message }, { status: error.status });
    }

    throw error;
  }
}

export const headers: HeadersFunction = () => ({ 'Cache-Control': 'private, no-store' });

export const meta: MetaFunction<typeof loader> = ({ loaderData }) => {
  if (!loaderData) {
    return [{ title: `Not found · ${BRAND.name}` }];
  }

  const { app, origin } = loaderData;

  return shareMeta({
    origin,
    url: `${origin}/remix/${app.slug}`,
    title: `Remix ${app.name} · ${BRAND.name}`,
    description: app.summary || `${app.name}, built with ${BRAND.name}. Make your own copy and change it.`,
    cardPath: `/api/og/app/${app.slug}.svg`,
  });
};

export default function RemixPage() {
  const { app, signedIn } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state !== 'idle';

  return (
    <div className="h-full w-full overflow-y-auto bg-devr-elements-background-depth-1 text-devr-elements-textPrimary">
      <PublicPageHeader signedIn={signedIn} />
      <main
        id="main"
        className="mx-auto grid max-w-6xl gap-10 px-5 py-10 sm:py-14 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]"
      >
        <AppPreviewFrame name={app.name} url={app.previewUrl} cardPath={`/api/og/app/${app.slug}.svg`} />

        <section aria-labelledby="remix-title" className="flex flex-col">
          <p className="inline-flex w-fit items-center gap-1.5 rounded-full border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-3 h-7 text-[12.5px] text-devr-elements-textSecondary">
            <span className="i-ph:tag" aria-hidden="true" /> {app.category}
          </p>
          <h1
            id="remix-title"
            className="mt-4 text-[34px] sm:text-[42px] font-semibold tracking-[-0.035em] leading-[1.08]"
          >
            {app.name}
          </h1>
          {app.author ? <p className="mt-2 text-[14px] text-devr-elements-textTertiary">Made by {app.author}</p> : null}
          <p className="mt-5 text-[16px] leading-[1.6] text-devr-elements-textSecondary">
            {app.summary || 'An app built and published with Devr.'}
          </p>

          <Form method="post" className="mt-8">
            <button
              type="submit"
              disabled={busy}
              className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-accent-500 px-6 text-[15px] font-medium text-onaccent shadow-[0_1px_2px_rgba(0,0,0,0.12)] hover:bg-accent-600 disabled:opacity-60 focus-visible:outline-none focus-visible:shadow-[var(--studio-focus-ring)] sm:w-auto"
            >
              {busy ? (
                <span className="i-svg-spinners:90-ring-with-bg" aria-hidden="true" />
              ) : (
                <span className="i-ph:git-fork" aria-hidden="true" />
              )}
              {signedIn ? `Remix in ${BRAND.name}` : `Sign in to remix`}
            </button>
          </Form>
          {result && 'error' in result ? (
            <p
              role="alert"
              className="mt-3 rounded-[12px] bg-red-500/10 px-3 py-2 text-[13px] text-red-700 dark:text-red-300"
            >
              {result.error}
            </p>
          ) : null}

          <ul className="mt-6 flex flex-col gap-2 text-[13.5px] text-devr-elements-textSecondary">
            <li className="flex items-start gap-2">
              <span className="i-ph:check mt-0.5 shrink-0" aria-hidden="true" /> You get your own project with a copy of
              the app’s code, ready to change by describing what you want.
            </li>
            <li className="flex items-start gap-2">
              <span className="i-ph:lock-simple mt-0.5 shrink-0" aria-hidden="true" /> Its data, users and secrets are
              never copied.
            </li>
            <li className="flex items-start gap-2">
              <span className="i-ph:user-circle mt-0.5 shrink-0" aria-hidden="true" /> The original is credited in your
              copy.
            </li>
          </ul>
          {app.remixCount > 0 ? (
            <p className="mt-6 text-[13px] text-devr-elements-textTertiary">
              Remixed {app.remixCount} time{app.remixCount === 1 ? '' : 's'}
            </p>
          ) : null}
          {app.previewUrl ? (
            <a
              href={app.previewUrl}
              target="_blank"
              rel="noopener"
              className="mt-6 inline-flex w-fit items-center gap-1 text-[14px] font-medium underline underline-offset-4"
            >
              Open the app <span className="i-ph:arrow-up-right" aria-hidden="true" />
            </a>
          ) : null}
        </section>
      </main>
      <PublicPageFooter />
    </div>
  );
}
