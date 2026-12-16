import { pricingCatalog } from '@devr/cloud/catalog';
import { useLoaderData } from 'react-router';
import type { LoaderFunctionArgs, MetaFunction } from 'react-router';
import { PublicPage } from '~/components/public/PublicPage';
import { getTeamEnv } from '~/lib/.server/team/sql';
import { BRAND, pageTitle, publicLinks } from '~/lib/brand';
import { formatUsd } from '~/lib/pricing';

/*
 * /pricing, public in both editions (no sign-in). The plans and credit packs
 * come from the Devr Cloud price list; a build without the Cloud code shows
 * only the open-source edition. It promises only what is built: AI credits
 * are charged; publishing apps is not.
 */

export function loader({ context }: LoaderFunctionArgs) {
  return {
    catalog: pricingCatalog(),
    signedIn: Boolean(context.teamUser),
    sourceUrl: publicLinks(getTeamEnv(context)).source,
  };
}

export const meta: MetaFunction = () => [
  { title: pageTitle('Pricing') },
  {
    name: 'description',
    content: `${BRAND.name} pricing: one plan per organization, unlimited members, one shared balance of AI credits.`,
  },
];

const card =
  'flex flex-col rounded-[18px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-6 shadow-[var(--studio-shadow-sm)]';

function Check({ children }: { children: string }) {
  return (
    <li className="flex items-start gap-2 text-[14px] text-devr-elements-textSecondary">
      <span aria-hidden="true" className="i-ph:check mt-0.5 shrink-0 text-accent-500" />
      {children}
    </li>
  );
}

export default function PricingRoute() {
  const { catalog, signedIn, sourceUrl } = useLoaderData<typeof loader>();
  const start = signedIn ? '/settings/billing' : '/login?next=%2Fsettings%2Fbilling';

  return (
    <PublicPage current="/pricing" signedIn={signedIn}>
      <section className="mx-auto max-w-[720px] pb-10 pt-8 text-center">
        <h1 className="text-[36px] font-semibold leading-[1.1] tracking-[-0.035em] text-devr-elements-textPrimary sm:text-[44px]">
          Simple pricing for your whole team
        </h1>
        <p className="mt-4 text-[17px] leading-[1.55] text-devr-elements-textSecondary">
          One plan per organization. Invite as many people as you like: everyone shares one balance of AI credits.
        </p>
      </section>

      {catalog ? (
        <>
          <section aria-labelledby="plans" className="grid gap-4 md:grid-cols-3">
            <h2 id="plans" className="sr-only">
              Monthly plans
            </h2>
            {catalog.plans.map((plan, index) => (
              <div key={plan.lookupKey} className={card}>
                <h3 className="text-[16px] font-semibold text-devr-elements-textPrimary">{plan.name}</h3>
                <p className="mt-3">
                  <span className="text-[40px] font-semibold tracking-[-0.03em] text-devr-elements-textPrimary">
                    {formatUsd(plan.amountUsd)}
                  </span>
                  <span className="text-[15px] text-devr-elements-textSecondary"> / month</span>
                </p>
                <ul className="mt-5 space-y-2.5">
                  <Check>{`${formatUsd(plan.monthlyCreditsUsd)} in AI credits every month`}</Check>
                  <Check>Unlimited members, one shared balance</Check>
                  <Check>Publishing your apps included</Check>
                  <Check>Add credit packs whenever you need more</Check>
                </ul>
                <a
                  href={start}
                  className={
                    index === 1
                      ? 'mt-6 inline-flex h-11 items-center justify-center rounded-full bg-accent-500 text-[15px] font-medium text-onaccent hover:bg-accent-600'
                      : 'mt-6 inline-flex h-11 items-center justify-center rounded-full border border-devr-elements-borderColor text-[15px] font-medium text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2'
                  }
                >
                  Choose {plan.name}
                </a>
              </div>
            ))}
          </section>

          <section aria-labelledby="packs" className="mt-14">
            <h2 id="packs" className="text-[22px] font-semibold tracking-[-0.02em] text-devr-elements-textPrimary">
              Credit packs
            </h2>
            <p className="mt-2 max-w-[60ch] text-[15px] text-devr-elements-textSecondary">
              Need more in a busy month? Add a one-time pack to your organization’s balance. Pack credits never expire.
              Packs need an active plan.
            </p>
            <div className="mt-5 grid gap-3 sm:grid-cols-2 md:grid-cols-4">
              {catalog.creditPacks.map((pack) => (
                <div key={pack.lookupKey} className={card}>
                  <span className="text-[28px] font-semibold tracking-[-0.02em] text-devr-elements-textPrimary">
                    {formatUsd(pack.amountUsd)}
                  </span>
                  <span className="mt-1 text-[14px] text-devr-elements-textSecondary">
                    {formatUsd(pack.creditsUsd)} of AI credits
                  </span>
                </div>
              ))}
            </div>
          </section>

          <section aria-labelledby="how" className="mt-14 grid gap-8 md:grid-cols-2">
            <div>
              <h2 id="how" className="text-[22px] font-semibold tracking-[-0.02em] text-devr-elements-textPrimary">
                How credits work
              </h2>
              <p className="mt-3 text-[15px] leading-[1.6] text-devr-elements-textSecondary">
                One credit is worth one dollar. Each time Devr’s AI works on your app, it uses credits equal to{' '}
                <strong className="text-devr-elements-textPrimary">
                  {catalog.aiMarkup}× what the AI provider charges
                </strong>{' '}
                for that work. If a step costs the provider 10 cents, it uses 20 cents of credits. The difference pays
                for running Devr: the builder, hosting, backups and support.
              </p>
            </div>
            <ul className="space-y-3 text-[15px] leading-[1.55] text-devr-elements-textSecondary">
              <li>
                <strong className="text-devr-elements-textPrimary">Plan credits reset monthly.</strong> Each renewal
                adds a new month of credits; whatever was left from the month before expires.
              </li>
              <li>
                <strong className="text-devr-elements-textPrimary">Publishing is included.</strong> Only AI work uses
                credits; publishing your apps does not.
              </li>
              <li>
                <strong className="text-devr-elements-textPrimary">No surprises at zero.</strong> When credits run out,
                builds stop cleanly. Nothing is deleted. Add credits and carry on.
              </li>
              <li>
                <strong className="text-devr-elements-textPrimary">Limits per person.</strong> Owners can cap what each
                member spends per day or month.
              </li>
            </ul>
          </section>
        </>
      ) : null}

      <section className="mt-14 rounded-[18px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 p-6">
        <h2 className="text-[18px] font-semibold text-devr-elements-textPrimary">Prefer to run it yourself?</h2>
        <p className="mt-2 max-w-[70ch] text-[15px] text-devr-elements-textSecondary">
          Devr Community is the open-source edition: run it on your own server with your own AI keys, with no plan and
          no credits.{' '}
          {sourceUrl ? (
            <>
              <a href={sourceUrl} rel="noopener" className="font-medium text-devr-elements-textPrimary underline">
                Get the source
              </a>
              .
            </>
          ) : (
            'The source is coming soon.'
          )}
        </p>
      </section>

      {catalog ? (
        <p className="mt-6 text-[13px] text-devr-elements-textTertiary">
          Prices in US dollars. Taxes may be added at checkout where they apply. Payments are handled by Stripe. See the{' '}
          <a href="/terms" className="underline">
            terms
          </a>{' '}
          and{' '}
          <a href="/privacy" className="underline">
            privacy policy
          </a>
          .
        </p>
      ) : null}
    </PublicPage>
  );
}
