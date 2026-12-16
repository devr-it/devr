import ReactMarkdown, { type Components } from 'react-markdown';
import { data, useLoaderData } from 'react-router';
import type { LoaderFunctionArgs, MetaFunction } from 'react-router';
import { PublicPage } from '~/components/public/PublicPage';
import { legalPage } from '~/lib/.server/legal';
import { pageTitle } from '~/lib/brand';

/*
 * /terms and /privacy, public in both editions. The text is Markdown from
 * app/content/legal/ (no raw HTML is rendered). Both are drafts until legal
 * review is done, and say so at the top.
 */

export function loader({ request, context }: LoaderFunctionArgs) {
  const found = legalPage(new URL(request.url).pathname);

  if (!found) {
    throw data('Not found', { status: 404 });
  }

  return { ...found, signedIn: Boolean(context.teamUser) };
}

export const meta: MetaFunction<typeof loader> = ({ loaderData }) => [
  { title: pageTitle(loaderData?.title ?? 'Legal') },
  { name: 'robots', content: 'noindex' },
];

/* Each Markdown element gets the page's type styles directly. */
const ELEMENTS: Components = {
  h1: ({ children }) => (
    <h1 className="mb-2 text-[34px] font-semibold tracking-[-0.03em] text-devr-elements-textPrimary">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="mb-2 mt-9 text-[19px] font-semibold text-devr-elements-textPrimary">{children}</h2>
  ),
  p: ({ children }) => <p className="mt-3">{children}</p>,
  ul: ({ children }) => <ul className="mt-3 list-disc space-y-1.5 pl-6">{children}</ul>,
  strong: ({ children }) => <strong className="font-semibold text-devr-elements-textPrimary">{children}</strong>,
  a: ({ children, href }) => (
    <a href={href} className="text-devr-elements-textPrimary underline">
      {children}
    </a>
  ),
};

export default function LegalRoute() {
  const { page, markdown, signedIn } = useLoaderData<typeof loader>();

  return (
    <PublicPage current={`/${page}`} signedIn={signedIn}>
      <div
        role="note"
        className="mx-auto mb-8 max-w-[760px] rounded-[14px] border border-amber-500/40 bg-amber-500/10 px-5 py-4 text-[14px] text-amber-900 dark:text-amber-200"
      >
        <strong className="font-semibold">Draft — under legal review.</strong> This text is not final and may change
        before Devr Cloud launches.
      </div>
      <article className="mx-auto max-w-[760px] text-[15px] leading-[1.7] text-devr-elements-textSecondary">
        <ReactMarkdown skipHtml components={ELEMENTS}>
          {markdown}
        </ReactMarkdown>
      </article>
    </PublicPage>
  );
}
