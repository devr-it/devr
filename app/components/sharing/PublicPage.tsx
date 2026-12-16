import { StudioMark } from '~/components/team/StudioMark';
import { BRAND } from '~/lib/brand';

/* Shared parts of the public app pages (/remix/<slug>, /share/<token>). */

export function PublicPageHeader({ signedIn }: { signedIn: boolean }) {
  return (
    <header className="sticky top-0 z-40 border-b border-devr-elements-borderColor bg-[var(--studio-glass)] backdrop-blur-xl">
      <nav aria-label="Main" className="mx-auto flex h-16 max-w-6xl items-center gap-4 px-5">
        <a href="/welcome" aria-label={`${BRAND.name} home`} className="shrink-0">
          <StudioMark />
        </a>
        {signedIn ? null : (
          <a
            href="/welcome"
            className="ml-auto text-[14px] text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
          >
            What is {BRAND.name}?
          </a>
        )}
        <a
          href={signedIn ? '/' : '/login'}
          className={`${signedIn ? 'ml-auto ' : ''}inline-flex h-9 items-center rounded-full bg-accent-500 px-4 text-[14px] font-medium text-onaccent hover:bg-accent-600 focus-visible:outline-none focus-visible:shadow-[var(--studio-focus-ring)]`}
        >
          {signedIn ? 'Open Studio' : 'Sign in'}
        </a>
      </nav>
    </header>
  );
}

export function PublicPageFooter() {
  return (
    <footer className="border-t border-devr-elements-borderColor px-5 py-8">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4">
        <a href="/welcome" className="inline-flex items-center gap-2 text-[13px] text-devr-elements-textSecondary">
          <StudioMark size="sm" showName={false} /> Made with {BRAND.name}
        </a>
        <span className="text-[13px] text-devr-elements-textTertiary">{BRAND.tagline}</span>
      </div>
    </footer>
  );
}

/**
 * A still preview of the live app: the page itself, scaled down in a browser
 * frame and not interactive. Without an app address, the share card instead.
 */
export function AppPreviewFrame({ name, url, cardPath }: { name: string; url: string | null; cardPath: string }) {
  return (
    <figure className="overflow-hidden rounded-[22px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 shadow-[var(--studio-shadow-lg)]">
      <div className="flex h-10 items-center gap-3 border-b border-devr-elements-borderColor px-4">
        <span className="flex gap-1.5" aria-hidden="true">
          <span className="h-2.5 w-2.5 rounded-full bg-[#FF5F57]" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#FEBC2E]" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#28C840]" />
        </span>
        <span className="mx-auto truncate text-[12px] text-devr-elements-textTertiary">
          {url ? url.replace(/^https?:\/\//, '') : name}
        </span>
      </div>
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-devr-elements-background-depth-1">
        <img src={cardPath} alt="" className="absolute inset-0 h-full w-full object-cover" />
        {url ? (
          <iframe
            src={url}
            title={`Preview of ${name}`}
            loading="lazy"
            tabIndex={-1}
            sandbox="allow-scripts allow-same-origin"
            className="pointer-events-none absolute left-0 top-0 h-[200%] w-[200%] origin-top-left scale-50 border-0 bg-white"
          />
        ) : null}
      </div>
      <figcaption className="sr-only">A preview of {name}.</figcaption>
    </figure>
  );
}
