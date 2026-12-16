import { lazy, Suspense } from 'react';
import { useLoaderData, type LoaderFunctionArgs, type MetaFunction } from 'react-router';
import { platformPage } from '~/lib/.server/platform-route';
import { pageTitle } from '~/lib/brand';

/*
 * /operator: Devr Cloud's platform operator dashboard. The page and its data
 * come from the Cloud code; Community (and anyone who isn't an operator) gets
 * the same 404 as a page that doesn't exist.
 */

interface PageData {
  email: string;
}

export const meta: MetaFunction<typeof loader> = ({ loaderData }) => [
  { title: loaderData ? 'Devr operator' : pageTitle() },
  { name: 'robots', content: 'noindex' },
];

export const loader = (args: LoaderFunctionArgs) => platformPage<PageData>('page', args);

/** The dashboard comes from the Devr Cloud code; the Community tree has none (and its loader already said 404). */
function NoDashboard(_props: { email: string }) {
  return null;
}

const Dashboard = lazy(() =>
  import('@devr/cloud/operator-ui').then((module) => ({ default: module.OperatorDashboard ?? NoDashboard })),
);

export default function OperatorRoute() {
  const page = useLoaderData<typeof loader>();

  return (
    <main className="min-h-full w-full overflow-y-auto bg-devr-elements-background-depth-2">
      <Suspense fallback={null}>
        <Dashboard email={page.email} />
      </Suspense>
    </main>
  );
}
