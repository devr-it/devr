/*
 * The document shell for every page: <html>, <head>, the global stylesheets,
 * the navigation rail for signed-in team members, toasts and confirm dialogs,
 * plus the error page shown when a route fails.
 */
import { cloudExtension } from '@devr/cloud/extension';
import * as nano from '@nanostores/react';
import resetCssUrl from '@unocss/reset/tailwind-compat.css?url';
import { lazy, Suspense, useEffect, type ComponentType, type ReactNode } from 'react';
import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useLocation,
  useMatches,
  useRouteError,
  useRouteLoaderData,
  type LinksFunction,
  type LoaderFunctionArgs,
} from 'react-router';
import { cssTransition, ToastContainer, type ToastContainerProps } from 'react-toastify';
import toastCssUrl from 'react-toastify/dist/ReactToastify.css?url';
import 'virtual:uno.css';
import * as perfDebug from './components/debug/PerformanceMonitor';
import * as perf from './lib/performance/metrics';
import * as runtimeBoot from './lib/performance/runtime-preboot';
import * as hydration from './lib/project-runtime/hydration';
import * as themes from './lib/stores/theme';
import appCssUrl from './styles/index.scss?url';
import * as indent from './utils/stripIndent';
import { FloatingAccountMenu } from '~/components/header/AccountMenu';
import { hasTopBar } from '~/components/layout/BuilderPage';
import { SignedInNotice } from '~/components/team/SignedInNotice';
import { StudioRail } from '~/components/team/StudioRail';
import { ConfirmHost } from '~/components/ui/ConfirmHost';
import { editionName } from '~/lib/edition';
import { photoUrlFor } from '~/lib/team/account';
import { eventLogger } from '~/utils/logger';

/* ------------------------------------------------------------------------ */
/* Head                                                                      */
/* ------------------------------------------------------------------------ */

const FONT_STYLESHEET = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap';

/** Stylesheets in cascade order: the toast library, the reset, then ours. */
const STYLESHEETS = [toastCssUrl, resetCssUrl, appCssUrl];

export const links: LinksFunction = () => [
  // Icons
  { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
  { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },

  // Our own CSS is render-blocking, so start fetching it as early as possible.
  ...[resetCssUrl, appCssUrl].map((href) => ({ rel: 'preload', as: 'style', href })),
  ...STYLESHEETS.map((href) => ({ rel: 'stylesheet', href })),

  /*
   * The web font is only preloaded here; DocumentShell attaches it after the
   * first render so it never blocks painting.
   */
  { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
  { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossOrigin: 'anonymous' },
  { rel: 'preload', href: FONT_STYLESHEET, as: 'style' },
];

/*
 * Runs synchronously in <head>, before the body is parsed, so the first paint
 * already has the right theme and layout. Without it a dark-mode visitor would
 * see a flash of the light theme until React hydrates. It reads the same
 * localStorage keys the app writes later:
 *
 *   devr_theme       'light' | 'dark' (older 'dark-*' presets count as dark);
 *                    when absent the OS preference decides
 *   devr_rail        'expanded' | 'collapsed'; when absent, expanded on wide screens
 *   devr_chat_width  chat column width in px, applied when within 320–2000
 *
 * Storage can throw (private mode, blocked cookies), hence the try blocks.
 */
const PREPAINT_SCRIPT = indent.stripIndents`
  (function () {
    var root = document.documentElement;
    var store = null;

    try {
      store = window.localStorage;
    } catch (e) {}

    function read(key) {
      try {
        return store ? store.getItem(key) : null;
      } catch (e) {
        return null;
      }
    }

    var rail = read('devr_rail');

    if (rail === 'expanded' || (rail === null && window.innerWidth >= 1280)) {
      root.dataset.railExpanded = '';
    }

    var chatWidth = Number(read('devr_chat_width'));

    if (chatWidth >= 320 && chatWidth <= 2000) {
      root.style.setProperty('--chat-user-width', chatWidth + 'px');
    }

    var theme = read('devr_theme');
    var mode;

    if (theme) {
      mode = theme === 'dark' || theme.indexOf('dark-') === 0 ? 'dark' : 'light';
    } else {
      mode = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }

    root.setAttribute('data-theme', mode);
  })();
`;

/* ------------------------------------------------------------------------ */
/* Data                                                                      */
/* ------------------------------------------------------------------------ */

/** The signed-in team member, if any, for the navigation rail. */
export function loader({ context }: LoaderFunctionArgs) {
  const member = context.teamUser;

  // Community or Devr Cloud (the Cloud code's own screens); a plain value, no secrets.
  const edition = editionName(context.cloudflare?.env);

  if (!member) {
    return { studioUser: null, edition };
  }

  return {
    edition,
    studioUser: {
      name: member.name,
      email: member.email,
      role: member.role,
      teamName: member.orgName ?? null,
      photoUrl: photoUrlFor(member.photoVersion),

      // Devr Cloud: signed up with an email that is not confirmed yet (a banner offers a new link).
      emailUnverified: Boolean(member.emailUnverified),
    },
  };
}

/*
 * Pages that stand alone: no navigation rail and no background project runtime
 * boot. That covers the public landing page, first-run setup, and public app
 * pages (remix and share links), which should stay light for visitors.
 */
const STANDALONE_PATHS = new Set<string>(['/welcome', '/setup', ...cloudExtension.standalonePaths]);
const STANDALONE_PATH_PREFIXES = ['/remix/', '/share/'];

function isStandalonePath(pathname: string): boolean {
  return STANDALONE_PATHS.has(pathname) || STANDALONE_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/* ------------------------------------------------------------------------ */
/* Toasts                                                                    */
/* ------------------------------------------------------------------------ */

// Keyframes for these class names live in the global stylesheet.
const toastTransition = cssTransition({ enter: 'sy-toast-in', exit: 'sy-toast-out' });

const TOAST_ICON_CLASSES: Record<string, string> = {
  success: 'i-ph:check-circle-fill text-devr-elements-icon-success',
  error: 'i-ph:warning-circle-fill text-devr-elements-icon-error',
  warning: 'i-ph:warning-fill text-amber-500',
  info: 'i-ph:info-fill text-devr-elements-textSecondary',
};

const toastIcon: ToastContainerProps['icon'] = ({ type }) => {
  const icon = TOAST_ICON_CLASSES[type];
  return icon ? <span aria-hidden="true" className={`${icon} text-[20px]`} /> : undefined;
};

const toastCloseButton: ToastContainerProps['closeButton'] = ({ closeToast }) => (
  <button type="button" aria-label="Dismiss" className="Toastify__close-button" onClick={closeToast}>
    <span className="i-ph:x text-[15px]" />
  </button>
);

/** Where and how toasts appear: newest on top in the bottom-right corner, gone after three seconds. */
const TOAST_SETTINGS: ToastContainerProps = {
  position: 'bottom-right',
  autoClose: 3000,
  newestOnTop: true,
  hideProgressBar: true,
  pauseOnFocusLoss: true,
  transition: toastTransition,
  icon: toastIcon,
  closeButton: toastCloseButton,
};

const Toasts = () => <ToastContainer {...TOAST_SETTINGS} />;

/* ------------------------------------------------------------------------ */
/* Document                                                                  */
/* ------------------------------------------------------------------------ */

/** Attaches the preloaded web font stylesheet once the page has rendered. */
function useDeferredFont() {
  useEffect(() => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = FONT_STYLESHEET;
    document.head.appendChild(link);

    return () => {
      link.remove();
    };
  }, []);
}

/*
 * React Router wraps both the route tree and the error page in this export.
 * The pre-paint script sets the theme before hydration, and the server cannot
 * know the visitor's stored theme, so <html> suppresses the attribute mismatch.
 */
const VIEWPORT = 'width=device-width, initial-scale=1';

// Devr Cloud only (app/cloud/signup-ui.tsx); the Community tree has no banner.
const NoBanner: ComponentType<{ email: string }> = () => null;

const VerifyBanner = lazy(() =>
  import('@devr/cloud/signup-ui').then((module) => ({ default: module.VerifyEmailBanner ?? NoBanner })),
);

export function Layout({ children }: { children: ReactNode }) {
  const activeTheme = nano.useStore(themes.themeStore);
  const path = useLocation().pathname;
  const rootData = useRouteLoaderData<typeof loader>('root');
  const showRail = !!rootData?.studioUser && !isStandalonePath(path);
  const railMarker = showRail ? '' : undefined;
  const matches = useMatches();

  useDeferredFont();

  // Keep <html data-theme> in step when the theme is switched at runtime.
  useEffect(() => {
    document.documentElement.dataset.theme = activeTheme;
  }, [activeTheme]);

  // Hydration is done; the in-browser runtime may now attach its frame (see lib/projectRuntime).
  useEffect(() => {
    hydration.markHydrated();
  }, []);

  return (
    <html
      lang="en"
      className="h-full w-full"
      data-theme={activeTheme}
      data-studio-rail={railMarker}
      suppressHydrationWarning
    >
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content={VIEWPORT} />
        <Meta />
        <Links />
        <script dangerouslySetInnerHTML={{ __html: PREPAINT_SCRIPT }} />
      </head>
      <body className="h-full w-full">
        {showRail && <StudioRail />}
        {showRail && !hasTopBar(matches) && <FloatingAccountMenu />}
        {children}
        {rootData?.studioUser?.emailUnverified && !isStandalonePath(path) ? (
          <Suspense fallback={null}>
            <VerifyBanner email={rootData.studioUser.email} />
          </Suspense>
        ) : null}
        <ConfirmHost />
        <Toasts />
        {rootData?.studioUser ? (
          <SignedInNotice email={rootData.studioUser.email} teamName={rootData.studioUser.teamName} />
        ) : null}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

/* ------------------------------------------------------------------------ */
/* App                                                                       */
/* ------------------------------------------------------------------------ */

function StudioApp() {
  const startTheme = nano.useStore(themes.themeStore);
  const standalone = isStandalonePath(useLocation().pathname);

  // Once per page load: performance marks, logging, housekeeping.
  useEffect(() => {
    const launch = perf.journeys.appLaunch;
    launch.start();
    launch.reactHydrated();
    perf.observeWebVitals();

    eventLogger.info('Application initialized', { theme: startTheme });

    // Clear the retired `eventLogs` cookie, which used to ride along on every request.
    document.cookie = 'eventLogs=; Max-Age=0; path=/';
  }, []);

  // Start the in-browser runtime early, except on standalone pages.
  useEffect(() => {
    if (standalone) {
      return;
    }

    runtimeBoot.prebootRuntime();
  }, [standalone]);

  // Layout is applied by React Router around this component; do not wrap it again here.
  return (
    <>
      <Outlet />
      <perfDebug.PerformanceMonitor />
    </>
  );
}

export default StudioApp;

/* ------------------------------------------------------------------------ */
/* Error page                                                                */
/* ------------------------------------------------------------------------ */

const PRIMARY_ACTION =
  'inline-flex h-10 items-center gap-1.5 rounded-[12px] bg-accent-500 px-4 text-[14px] font-medium text-onaccent shadow-[var(--studio-shadow-sm)] transition-colors hover:bg-accent-600';

const SECONDARY_ACTION =
  'inline-flex h-10 items-center rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-4 text-[14px] font-medium text-devr-elements-textPrimary transition-colors hover:bg-devr-elements-background-depth-3';

/** Two tilted cards with an icon on top: a small illustration for the error page. */
function ErrorIllustration({ icon }: { icon: string }) {
  return (
    <div aria-hidden="true" className="relative mb-7 h-24 w-28">
      <span className="absolute left-2 top-5 h-16 w-20 -rotate-6 rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[var(--studio-shadow-sm)]" />
      <span className="absolute right-2 top-1 flex h-16 w-20 rotate-3 items-center justify-center rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[var(--studio-shadow-md)]">
        <span className={`${icon} text-[30px] text-devr-elements-textSecondary`} />
      </span>
    </div>
  );
}

/*
 * Shown for any route that throws and for unknown URLs. Layout still wraps it,
 * so the navigation rail stays available as a way back.
 */
export function ErrorBoundary() {
  const error = useRouteError();
  const status = isRouteErrorResponse(error) ? error.status : 500;
  const notFound = status === 404 && isRouteErrorResponse(error);

  const copy = notFound
    ? {
        label: 'Not found',
        title: 'This page isn’t here',
        detail: 'The link may be old, or the app or project was moved or removed.',
      }
    : {
        label: `Error ${status}`,
        title: 'Something went wrong',
        detail: 'Devr hit a problem showing this page. Try again in a moment.',
      };

  return (
    <main className="flex min-h-full w-full items-center justify-center bg-devr-elements-background-depth-2 px-6 py-16">
      <div className="sy-page flex max-w-[420px] flex-col items-center text-center">
        <ErrorIllustration icon={notFound ? 'i-ph:compass' : 'i-ph:warning-circle'} />
        <p className="text-[12px] font-medium uppercase tracking-[0.08em] text-devr-elements-textTertiary">
          {copy.label}
        </p>
        <h1 className="mt-2 text-[28px] font-semibold tracking-[-0.03em] text-devr-elements-textPrimary">
          {copy.title}
        </h1>
        <p className="mt-2 text-[15px] leading-relaxed text-devr-elements-textSecondary">{copy.detail}</p>
        <div className="mt-7 flex flex-wrap items-center justify-center gap-2">
          <a href="/" className={PRIMARY_ACTION}>
            <span aria-hidden="true" className="i-ph:house" /> Go home
          </a>
          {notFound ? (
            <a href="/projects" className={SECONDARY_ACTION}>
              Your projects
            </a>
          ) : (
            <button type="button" onClick={() => window.location.reload()} className={SECONDARY_ACTION}>
              Try again
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
