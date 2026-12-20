import { cloudExtension } from '@devr/cloud/extension';
import * as React from 'react';
import { redirect, useLoaderData } from 'react-router';
import type { LoaderFunctionArgs, MetaFunction } from 'react-router';
import * as toaster from 'react-toastify';
import { BrandGlyph, StudioMark } from '~/components/team/StudioMark';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import { formatStars, githubStars } from '~/lib/.server/web/github-stars';
import { publicOrigin } from '~/lib/.server/web/public-origin';
import { BRAND, publicLinks } from '~/lib/brand';
import { editionName } from '~/lib/edition';
import { classNames as joinClasses } from '~/utils/classNames';

/*
 * Public landing page for signed-out visitors (the team gate sends "/" here).
 * Server-rendered, no data fetching on the client, one tiny interactive bit
 * (copy the install command). The product picture is HTML and CSS, not an image.
 * The source, install command and desktop downloads only show once their
 * addresses are configured (publicLinks), so nothing links to a missing page.
 * On Devr Cloud the page is for people who sign up: no "run it yourself", and
 * sign-up is the main button.
 */

const TITLE = `${BRAND.name} · ${BRAND.tagline}`;

const CLOUD_DESCRIPTION =
  'Describe an app in plain words. Devr writes the brief, builds it, checks its own work and publishes it with its own database, sign-in and address.';

const DESCRIPTION = `${CLOUD_DESCRIPTION} Open source.`;

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const teamMode = isTeamModeConfigured(env);

  // Signed-in people go straight to the Studio.
  if (teamMode && context.teamUser) {
    throw redirect('/');
  }

  const links = publicLinks(env);

  // GitHub may not hold up the page: it gives up quietly.
  const stars = links.source
    ? await Promise.race([
        githubStars(links.source),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
      ])
    : null;

  return {
    teamMode,

    // Devr Cloud: anyone may sign up (/signup); elsewhere people sign in or open Devr.
    signup: teamMode && editionName(env) === 'cloud',
    links,
    origin: publicOrigin(request),
    stars: stars === null ? null : { count: stars, label: formatStars(stars) },
  };
}

export const meta: MetaFunction<typeof loader> = ({ loaderData }) => {
  const origin = loaderData?.origin ?? '';
  const image = `${origin}/social_preview_index.jpg`;
  const description = loaderData?.signup ? CLOUD_DESCRIPTION : DESCRIPTION;

  return [
    { title: TITLE },
    { name: 'description', content: description },
    { tagName: 'link', rel: 'canonical', href: `${origin}/welcome` },
    { property: 'og:type', content: 'website' },
    { property: 'og:site_name', content: BRAND.name },
    { property: 'og:title', content: TITLE },
    { property: 'og:description', content: description },
    { property: 'og:url', content: `${origin}/welcome` },
    { property: 'og:image', content: image },
    { property: 'og:image:alt', content: `${BRAND.name}: ${BRAND.tagline}` },
    { name: 'twitter:card', content: 'summary_large_image' },
    { name: 'twitter:title', content: TITLE },
    { name: 'twitter:description', content: description },
    { name: 'twitter:image', content: image },
    {
      'script:ld+json': {
        '@context': 'https://schema.org',
        '@type': 'SoftwareApplication',
        name: BRAND.name,
        description,
        applicationCategory: 'DeveloperApplication',
        operatingSystem: 'Web, macOS, Windows',
        license: 'https://opensource.org/licenses/MIT',
        url: `${origin}/welcome`,
      },
    },
  ];
};

const primaryCta =
  'inline-flex items-center justify-center gap-2 h-12 rounded-full bg-accent-500 px-6 text-[15px] font-medium text-onaccent shadow-[0_1px_2px_rgba(0,0,0,0.12)] hover:bg-accent-600 active:scale-[0.99] transition-all duration-200 focus-visible:outline-none focus-visible:shadow-[var(--studio-focus-ring)]';
const secondaryCta =
  'inline-flex items-center justify-center gap-2 h-12 rounded-full border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-6 text-[15px] font-medium text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-3 transition-colors duration-200 focus-visible:outline-none focus-visible:shadow-[var(--studio-focus-ring)]';

const sectionHeading =
  'text-[32px] sm:text-[40px] font-semibold tracking-[-0.035em] leading-[1.1] text-devr-elements-textPrimary';

const sectionLead = 'mt-4 text-[17px] leading-[1.55] text-devr-elements-textSecondary max-w-2xl';

/** One illustrated card: an icon class, a title and a sentence. */
const card = (icon: string, title: string, text: string) => ({ icon, title, text });

const STEPS = [
  {
    icon: 'i-ph:chat-circle-text',
    title: 'Describe',
    text: 'Say what you need the way you’d tell a colleague. No specs, no jargon.',
  },
  {
    icon: 'i-ph:list-checks',
    title: 'Brief',
    text: 'Devr turns it into a clear brief: screens, data and who can do what. Change anything before it builds.',
  },
  card(
    'i-ph:hammer',
    'Build',
    'It builds the app in a live preview, clicks through it like a person would, and fixes what it finds.',
  ),
  card(
    'i-ph:rocket-launch',
    'Publish',
    'One click puts it online at its own address. Try it on Dev, then promote it to Prod.',
  ),
];

const FEATURES = [
  card('i-ph:database', 'Its own database', 'Every app keeps its data safely, ready from the first screen.'),
  { icon: 'i-ph:sign-in', title: 'Sign-in', text: 'People sign in with email, or with their Devr account.' },
  {
    icon: 'i-ph:user-circle-gear',
    title: 'Roles',
    text: 'Decide who can see and change what, from members and admins to roles of your own.',
  },
  { icon: 'i-ph:files', title: 'Files', text: 'Photos, documents and other uploads, stored with the app.' },
  { icon: 'i-ph:globe-simple', title: 'Custom domain', text: 'Publish to your own address when you’re ready.' },
  {
    icon: 'i-ph:users-three',
    title: 'Team workspace',
    text: 'Shared projects, see who’s working on what, and checkpoints you can go back to.',
  },
  {
    icon: 'i-ph:books',
    title: 'Design systems & skills',
    text: 'A shared Hub of design systems and skills keeps every app on-brand and teaches Devr how your team works.',
  },
  {
    icon: 'i-ph:magic-wand',
    title: 'Fixes itself',
    text: 'After every build it tests the app and repairs errors on its own, before you notice them.',
  },
];

/* ---------- product picture (HTML/CSS, decorative) ---------- */

function Line({ className }: { className?: string }) {
  return <span className={joinClasses('block h-2 rounded-full bg-devr-elements-background-depth-3', className)} />;
}

function ProductPicture() {
  return (
    <figure className="relative mx-auto mt-14 sm:mt-20 w-full max-w-5xl">
      <figcaption className="sr-only">
        The Devr Studio: a conversation and its product brief on the left, the app being built in a live preview on the
        right.
      </figcaption>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-x-10 -top-10 bottom-0 rounded-[48px] bg-[radial-gradient(60%_60%_at_50%_30%,rgb(var(--sy-accent-500)/0.08),transparent_70%)]"
      />
      <div
        aria-hidden="true"
        className="relative overflow-hidden rounded-[22px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[var(--studio-shadow-lg)] select-none"
      >
        {/* Window bar */}
        <div className="flex items-center gap-3 border-b border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-4 h-11">
          <span className="flex gap-1.5">
            <span className="h-3 w-3 rounded-full bg-[#FF5F57]" />
            <span className="h-3 w-3 rounded-full bg-[#FEBC2E]" />
            <span className="h-3 w-3 rounded-full bg-[#28C840]" />
          </span>
          <span className="mx-auto flex items-center gap-2 rounded-full bg-devr-elements-background-depth-1 border border-devr-elements-borderColor px-3 h-6 text-[11px] text-devr-elements-textSecondary">
            <BrandGlyph className="h-3.5 w-3.5" /> Room booking
          </span>
          <span className="w-[54px]" />
        </div>

        <div className="grid md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] min-h-[420px]">
          {/* Conversation */}
          <div className="flex flex-col gap-3 border-b md:border-b-0 md:border-r border-devr-elements-borderColor p-4 sm:p-5 text-left">
            <div className="ml-auto max-w-[88%] rounded-[16px] rounded-br-[6px] bg-accent-500 px-3.5 py-2.5 text-[13px] leading-[1.45] text-onaccent">
              We need an easy way to book meeting rooms. People pick a room and a time; admins manage the rooms.
            </div>
            <div className="max-w-[94%] rounded-[16px] rounded-bl-[6px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 p-3.5">
              <div className="flex items-center gap-2 text-[12px] font-semibold text-devr-elements-textPrimary">
                <span className="i-ph:list-checks text-[14px]" /> Brief · Room booking
              </div>
              <dl className="mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[12px]">
                <dt className="text-devr-elements-textTertiary">Screens</dt>
                <dd className="text-devr-elements-textSecondary">Rooms, Book a room, My bookings, Admin</dd>
                <dt className="text-devr-elements-textTertiary">Data</dt>
                <dd className="text-devr-elements-textSecondary">Rooms, bookings</dd>
                <dt className="text-devr-elements-textTertiary">Roles</dt>
                <dd className="text-devr-elements-textSecondary">Member, admin</dd>
                <dt className="text-devr-elements-textTertiary">Checks</dt>
                <dd className="text-devr-elements-textSecondary">No double bookings</dd>
              </dl>
            </div>
            <div className="flex flex-col gap-1.5 px-1 text-[12px] text-devr-elements-textSecondary">
              <span className="flex items-center gap-2">
                <span className="i-ph:check-circle-fill text-green-600 dark:text-green-400" /> Built the app
              </span>
              <span className="flex items-center gap-2">
                <span className="i-ph:check-circle-fill text-green-600 dark:text-green-400" /> Clicked through every
                screen
              </span>
              <span className="flex items-center gap-2">
                <span className="i-ph:check-circle-fill text-green-600 dark:text-green-400" /> Fixed a date picker error
              </span>
            </div>
            <div className="mt-auto flex items-center gap-2 rounded-[14px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3 h-10 text-[12px] text-devr-elements-textTertiary">
              Ask for a change…
              <span className="ml-auto flex h-6 w-6 items-center justify-center rounded-full bg-accent-500 text-onaccent">
                <span className="i-ph:arrow-up-bold text-[12px]" />
              </span>
            </div>
          </div>

          {/* Live preview */}
          <div className="bg-devr-elements-background-depth-2 p-4 sm:p-6 text-left">
            <div className="h-full rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-4 sm:p-5">
              <SpreadRow>
                <div>
                  <div className="text-[15px] font-semibold text-devr-elements-textPrimary">Rooms</div>
                  <div className="text-[11px] text-devr-elements-textTertiary">Pick a room and a time</div>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-green-500/12 px-2.5 h-6 text-[11px] font-medium text-green-700 dark:text-green-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-current" /> Live
                </span>
              </SpreadRow>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {[
                  { name: 'Harbor', seats: '8 seats', slots: ['9:00', '11:30', '15:00'] },
                  { name: 'Lighthouse', seats: '4 seats', slots: ['10:00', '13:00'] },
                  { name: 'Dock', seats: '12 seats', slots: ['9:30', '16:00'] },
                  { name: 'Anchor', seats: '2 seats', slots: ['12:00', '14:30', '17:00'] },
                ].map((room, index) => (
                  <div
                    key={room.name}
                    className="rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 p-3"
                  >
                    <SpreadRow>
                      <span className="text-[13px] font-medium text-devr-elements-textPrimary">{room.name}</span>
                      <span className="text-[11px] text-devr-elements-textTertiary">{room.seats}</span>
                    </SpreadRow>
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {room.slots.map((slot, slotIndex) => (
                        <span
                          key={slot}
                          className={joinClasses(
                            'rounded-full px-2 h-5 inline-flex items-center text-[10.5px] font-medium',
                            index === 0 && slotIndex === 1
                              ? 'bg-accent-500 text-onaccent'
                              : 'border border-devr-elements-borderColor text-devr-elements-textSecondary',
                          )}
                        >
                          {slot}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-4 grid gap-2">
                <Line className="w-2/3" />
                <Line className="w-1/2" />
              </div>
              <div className="mt-4 flex justify-end">
                <span className="inline-flex items-center rounded-full bg-accent-500 px-4 h-8 text-[12px] font-medium text-onaccent">
                  Book Harbor at 11:30
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </figure>
  );
}

/* ---------- sections ---------- */

function CopyCommand({ command }: { command: string }) {
  const [justCopied, setJustCopied] = React.useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
    } catch {
      toaster.toast.error('Couldn’t copy. Select the command and copy it yourself.');
      return;
    }

    setJustCopied(true);
    toaster.toast.success('Copied. Paste it into a terminal on your server.');
    window.setTimeout(() => setJustCopied(false), 2_000);
  };

  return (
    <div className="mt-8 flex items-stretch overflow-hidden rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
      <code className="flex-1 overflow-x-auto whitespace-nowrap px-4 py-4 font-mono text-[13.5px] text-devr-elements-textPrimary">
        <span className="select-none text-devr-elements-textTertiary" aria-hidden="true">
          ${' '}
        </span>
        {command}
      </code>
      <button
        type="button"
        className="shrink-0 border-l border-devr-elements-borderColor px-4 text-[13px] font-medium text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2 transition-colors focus-visible:outline-none focus-visible:shadow-[var(--studio-focus-ring)]"
        onClick={copy}
      >
        <span className="inline-flex items-center gap-1.5">
          <span className={justCopied ? 'i-ph:check-bold' : 'i-ph:copy'} aria-hidden="true" />
          {justCopied ? 'Copied' : 'Copy'}
        </span>
      </button>
    </div>
  );
}

function GitHubStarButton({
  source,
  stars,
  className,
}: {
  source: string;
  stars: { count: number; label: string } | null;
  className?: string;
}) {
  const label =
    stars === null ? 'Star Devr on GitHub' : `Star Devr on GitHub, ${stars.count.toLocaleString('en-US')} stars`;

  return (
    <a
      href={source}
      rel="noopener"
      aria-label={label}
      title={label}
      className={joinClasses(
        'inline-flex h-9 items-stretch overflow-hidden rounded-full border border-devr-elements-borderColor bg-devr-elements-background-depth-1 text-[13px] font-medium text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2 transition-colors focus-visible:outline-none focus-visible:shadow-[var(--studio-focus-ring)]',
        className,
      )}
    >
      <span className="inline-flex items-center gap-1.5 px-3">
        <span className="i-ph:github-logo text-[16px]" aria-hidden="true" /> Star
      </span>
      {stars !== null ? (
        <span className="inline-flex items-center gap-1 border-l border-devr-elements-borderColor px-3 tabular-nums">
          <span className="i-ph:star-fill text-[12px] text-amber-500" aria-hidden="true" />
          {stars.label}
        </span>
      ) : null}
    </a>
  );
}

/** What someone running Devr on their own server should know up front. */
const SELF_HOST_FACTS = [
  'Needs Docker. Works on Linux and macOS servers, and on Windows with WSL.',
  'Your apps, data and keys stay on your server.',
  'Bring your own AI key; Anthropic is recommended.',
];

/** A row with its two ends pushed apart. */
const SpreadRow = ({ children }: { children: React.ReactNode }) => (
  <div className="flex items-center justify-between">{children}</div>
);

/** Running Devr yourself. Not on Devr Cloud, where people sign up instead. */
function OpenSourceSection({ links, stars }: Pick<Awaited<ReturnType<typeof loader>>, 'links' | 'stars'>) {
  return (
    <section
      id="open-source"
      aria-labelledby="open-source-heading"
      className="scroll-mt-16 border-t border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-5 py-20 sm:py-28"
    >
      <div className="mx-auto max-w-3xl">
        <h2 id="open-source-heading" className={sectionHeading}>
          Open source. Run it yourself.
        </h2>
        {links.installCommand ? (
          <>
            <p className={sectionLead}>
              Devr is MIT-licensed. One command starts the Studio, the host for your published apps and a database on
              your own server. Then open it in your browser to finish setup; no config files to edit.
            </p>
            <CopyCommand command={links.installCommand} />
          </>
        ) : (
          <p className={sectionLead}>Devr is MIT-licensed. Run it on your own server, with your own AI key.</p>
        )}
        <ul className="mt-6 flex flex-col gap-2 text-[14px] text-devr-elements-textSecondary">
          {SELF_HOST_FACTS.map((fact) => (
            <li key={fact} className="flex gap-2 items-start">
              <span className="i-ph:check mt-0.5 shrink-0" aria-hidden="true" /> {fact}
            </li>
          ))}
        </ul>
        {links.source ? (
          <div className="mt-8 flex flex-wrap items-center gap-4">
            <GitHubStarButton source={links.source} stars={stars} />
            <a
              href={links.source}
              className="inline-flex items-center gap-2 text-[15px] font-medium underline underline-offset-4 hover:opacity-80"
              rel="noopener"
            >
              View the source on GitHub
            </a>
          </div>
        ) : null}
      </div>
    </section>
  );
}

export default function WelcomeRoute() {
  const { teamMode, signup, stars, links } = useLoaderData<typeof loader>();
  const enter = teamMode ? { href: '/login', label: 'Sign in' } : { href: '/', label: 'Open Devr' };

  // The main button: sign up on Devr Cloud, else the way in.
  const start = signup
    ? { href: '/signup', label: 'Sign up' }
    : { href: enter.href, label: teamMode ? 'Sign in to your workspace' : 'Open Devr' };

  const plans = signup ? cloudExtension.plansLink : null;

  return (
    <div className="h-full w-full overflow-y-auto bg-devr-elements-background-depth-1 text-devr-elements-textPrimary scroll-smooth">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-accent-500 focus:px-4 focus:py-2 focus:text-onaccent"
      >
        Skip to content
      </a>

      <header className="sticky top-0 z-40 border-b border-devr-elements-borderColor bg-[var(--studio-glass)] backdrop-blur-xl">
        <nav aria-label="Main" className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-5">
          <a href="/welcome" aria-label={`${BRAND.name} home`} className="shrink-0">
            <StudioMark />
          </a>
          <ul className="hidden md:flex items-center gap-6 text-[14px] text-devr-elements-textSecondary">
            <li>
              <a className="hover:text-devr-elements-textPrimary transition-colors" href="#how">
                How it works
              </a>
            </li>
            <li>
              <a className="hover:text-devr-elements-textPrimary transition-colors" href="#features">
                What you get
              </a>
            </li>
            {links.desktopDownloads ? (
              <li>
                <a className="hover:text-devr-elements-textPrimary transition-colors" href="#download">
                  Download
                </a>
              </li>
            ) : null}
            {plans ? (
              <li>
                <a className="hover:text-devr-elements-textPrimary transition-colors" href={plans.href}>
                  {plans.label}
                </a>
              </li>
            ) : null}
            {signup ? null : (
              <li>
                <a className="hover:text-devr-elements-textPrimary transition-colors" href="#open-source">
                  Open source
                </a>
              </li>
            )}
          </ul>
          {signup ? (
            <a
              href={enter.href}
              className="ml-auto inline-flex h-9 shrink-0 items-center rounded-full px-2 text-[14px] font-medium text-devr-elements-textPrimary hover:opacity-80 focus-visible:outline-none focus-visible:shadow-[var(--studio-focus-ring)]"
            >
              {enter.label}
            </a>
          ) : links.source ? (
            <GitHubStarButton source={links.source} stars={stars} className="ml-auto hidden sm:inline-flex" />
          ) : null}
          <a
            href={signup ? start.href : enter.href}
            className={joinClasses(
              'inline-flex h-9 shrink-0 items-center rounded-full bg-accent-500 px-4 text-[14px] font-medium text-onaccent hover:bg-accent-600 transition-colors focus-visible:outline-none focus-visible:shadow-[var(--studio-focus-ring)]',
              signup ? '-ml-3' : links.source ? 'ml-auto sm:ml-0' : 'ml-auto',
            )}
          >
            {signup ? start.label : enter.label}
          </a>
        </nav>
      </header>

      <main id="main">
        {/* Hero */}
        <section className="relative overflow-hidden px-5 pt-16 sm:pt-24 pb-20 sm:pb-28 text-center">
          <div className="mx-auto max-w-3xl">
            <p className="inline-flex items-center gap-2 rounded-full border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-3 h-7 text-[13px] text-devr-elements-textSecondary">
              <span className="i-ph:sparkle" aria-hidden="true" /> The app builder for product teams
            </p>
            <h1 className="mt-6 text-[48px] sm:text-[72px] font-semibold tracking-[-0.045em] leading-[1.02]">
              {BRAND.tagline}
            </h1>
            <p className="mx-auto mt-6 max-w-2xl text-[18px] sm:text-[20px] leading-[1.5] text-devr-elements-textSecondary">
              Describe an app in plain words. Devr writes the brief, builds it, checks its own work and publishes it,
              with a real database, sign-in and its own address.
            </p>
            <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
              <a href={start.href} className={primaryCta}>
                {start.label}
                <span className="i-ph:arrow-right" aria-hidden="true" />
              </a>
              {links.desktopDownloads ? (
                <a href="#download" className={secondaryCta}>
                  <span className="i-ph:download-simple" aria-hidden="true" /> Get the desktop app
                </a>
              ) : null}
            </div>
            <p className="mt-5 text-[14px] text-devr-elements-textTertiary">
              {signup ? (
                <>
                  Already have an account?{' '}
                  <a href={enter.href} className="underline underline-offset-2 hover:text-devr-elements-textPrimary">
                    Sign in
                  </a>
                </>
              ) : (
                <>
                  Open source.{' '}
                  <a href="#open-source" className="underline underline-offset-2 hover:text-devr-elements-textPrimary">
                    Run it on your own server
                  </a>
                  {links.installCommand ? ' with one command.' : '.'}
                </>
              )}
            </p>
          </div>
          <ProductPicture />
        </section>

        {/* How it works */}
        <section
          id="how"
          aria-labelledby="how-heading"
          className="scroll-mt-16 border-t border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-5 py-20 sm:py-28"
        >
          <div className="mx-auto max-w-6xl">
            <h2 id="how-heading" className={sectionHeading}>
              From a sentence to a live app.
            </h2>
            <p className={sectionLead}>
              You stay in charge of what gets built. Devr does the building, the testing and the fixing.
            </p>
            <ol className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {STEPS.map((step, index) => (
                <li key={step.title} className="studio-card p-6">
                  <SpreadRow>
                    <span className="flex h-10 w-10 items-center justify-center rounded-[12px] bg-accent-500 text-onaccent">
                      <span className={joinClasses(step.icon, 'text-[20px]')} aria-hidden="true" />
                    </span>
                    <span className="text-[13px] font-medium text-devr-elements-textTertiary">Step {index + 1}</span>
                  </SpreadRow>
                  <h3 className="mt-5 text-[19px] font-semibold tracking-[-0.02em]">{step.title}</h3>
                  <p className="mt-2 text-[15px] leading-[1.55] text-devr-elements-textSecondary">{step.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* What you get */}
        <section id="features" aria-labelledby="features-heading" className="scroll-mt-16 px-5 py-20 sm:py-28">
          <div className="mx-auto max-w-6xl">
            <h2 id="features-heading" className={sectionHeading}>
              Real apps, not mockups.
            </h2>
            <p className={sectionLead}>
              Everything an app needs to be used by real people comes built in, so nobody has to wire it up.
            </p>
            <ul className="mt-12 grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-4">
              {FEATURES.map((feature) => (
                <li key={feature.title}>
                  <span className="flex h-10 w-10 items-center justify-center rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2">
                    <span className={joinClasses(feature.icon, 'text-[20px]')} aria-hidden="true" />
                  </span>
                  <h3 className="mt-4 text-[17px] font-semibold tracking-[-0.015em]">{feature.title}</h3>
                  <p className="mt-1.5 text-[15px] leading-[1.55] text-devr-elements-textSecondary">{feature.text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Download: only once there are desktop releases */}
        {links.desktopDownloads ? (
          <section id="download" aria-labelledby="download-heading" className="scroll-mt-16 px-5 pb-20 sm:pb-28">
            <div className="mx-auto max-w-6xl overflow-hidden rounded-[28px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-6 py-14 sm:px-14 sm:py-16 text-center">
              <BrandGlyph className="mx-auto h-14 w-14 drop-shadow-[0_6px_16px_rgba(0,0,0,0.18)]" />
              <h2 id="download-heading" className={joinClasses(sectionHeading, 'mt-6')}>
                Devr on your desktop.
              </h2>
              <p className={joinClasses(sectionLead, 'mx-auto')}>
                Your team’s Studio in its own window, with its own place in the Dock or taskbar.
              </p>
              <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
                <a href={links.desktopDownloads.macArm} className={primaryCta} rel="noopener">
                  <span className="i-ph:apple-logo-fill text-[18px]" aria-hidden="true" /> Download for macOS
                </a>
                <a href={links.desktopDownloads.windows} className={secondaryCta} rel="noopener">
                  <span className="i-ph:windows-logo-fill text-[18px]" aria-hidden="true" /> Download for Windows
                </a>
              </div>
              <p className="mt-5 text-[13px] text-devr-elements-textTertiary">
                Apple silicon Mac. On an Intel Mac,{' '}
                <a className="underline underline-offset-2" href={links.desktopDownloads.macIntel} rel="noopener">
                  download this one
                </a>
                . Every version is on{' '}
                <a className="underline underline-offset-2" href={links.desktopReleases ?? undefined} rel="noopener">
                  GitHub
                </a>
                .
              </p>
            </div>
          </section>
        ) : null}

        {signup ? (
          <section
            aria-labelledby="start-heading"
            className="border-t border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-5 py-20 text-center sm:py-28"
          >
            <div className="mx-auto max-w-3xl">
              <h2 id="start-heading" className={sectionHeading}>
                Ready to build your app?
              </h2>
              <p className={joinClasses(sectionLead, 'mx-auto')}>
                Create your account, choose a plan and describe what you need.
              </p>
              <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
                <a href={start.href} className={primaryCta}>
                  {start.label}
                </a>
                {plans ? (
                  <a href={plans.href} className={secondaryCta}>
                    See plans
                  </a>
                ) : null}
              </div>
            </div>
          </section>
        ) : (
          <OpenSourceSection links={links} stars={stars} />
        )}
      </main>

      <footer className="border-t border-devr-elements-borderColor px-5 py-10">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex gap-3 items-center">
            <StudioMark size="sm" />
            <span className="text-[13px] text-devr-elements-textTertiary">{BRAND.tagline}</span>
          </div>
          <nav aria-label="Footer">
            <ul className="flex flex-wrap gap-x-6 gap-y-2 text-[13px] text-devr-elements-textSecondary">
              <li>
                <a className="hover:text-devr-elements-textPrimary" href={enter.href}>
                  {enter.label}
                </a>
              </li>
              {links.desktopReleases ? (
                <li>
                  <a className="hover:text-devr-elements-textPrimary" href={links.desktopReleases} rel="noopener">
                    Desktop app
                  </a>
                </li>
              ) : null}
              {links.source ? (
                <>
                  <li>
                    <a className="hover:text-devr-elements-textPrimary" href={links.source} rel="noopener">
                      GitHub
                    </a>
                  </li>
                  <li>
                    <a
                      className="hover:text-devr-elements-textPrimary"
                      href={`${links.source}/blob/main/LICENSE`}
                      rel="noopener"
                    >
                      MIT License
                    </a>
                  </li>
                </>
              ) : null}
              {cloudExtension.footerLinks.map((item) => (
                <li key={item.href}>
                  <a className="hover:text-devr-elements-textPrimary" href={item.href}>
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </footer>
    </div>
  );
}
