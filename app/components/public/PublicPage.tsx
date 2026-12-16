import type { ReactNode } from 'react';
import { StudioMark } from '~/components/team/StudioMark';
import { BRAND } from '~/lib/brand';
import { classNames } from '~/utils/classNames';

/*
 * The frame of Devr's public pages (pricing, terms, privacy): a slim top bar,
 * the page, and a footer with the same links. Server-rendered, no client state.
 */

const NAV = [
  { href: '/pricing', label: 'Pricing' },
  { href: '/terms', label: 'Terms' },
  { href: '/privacy', label: 'Privacy' },
];

const linkClass =
  'rounded-full px-3 py-1.5 text-[14px] text-devr-elements-textSecondary transition-colors hover:text-devr-elements-textPrimary focus-visible:outline-none focus-visible:shadow-[var(--studio-focus-ring)]';

export function PublicPage({
  current,
  signedIn,
  children,
}: {
  current?: string;
  signedIn: boolean;
  children: ReactNode;
}) {
  return (
    <div className="min-h-full w-full overflow-y-auto bg-devr-elements-background-depth-1">
      <header className="mx-auto flex w-full max-w-[1080px] items-center justify-between gap-4 px-5 py-4">
        <a href="/" aria-label={`${BRAND.name} home`} className="rounded-lg">
          <StudioMark />
        </a>
        <nav aria-label="Devr" className="flex items-center gap-1">
          {NAV.map((item) => (
            <a
              key={item.href}
              href={item.href}
              aria-current={item.href === current ? 'page' : undefined}
              className={classNames(
                linkClass,
                'hidden sm:inline-flex',
                item.href === current && 'font-medium text-devr-elements-textPrimary',
              )}
            >
              {item.label}
            </a>
          ))}
          <a
            href={signedIn ? '/' : '/login'}
            className="ml-2 inline-flex h-9 items-center rounded-full bg-accent-500 px-4 text-[14px] font-medium text-onaccent transition-colors hover:bg-accent-600 focus-visible:outline-none focus-visible:shadow-[var(--studio-focus-ring)]"
          >
            {signedIn ? 'Open Devr' : 'Sign in'}
          </a>
        </nav>
      </header>

      <main className="mx-auto w-full max-w-[1080px] px-5 pb-16 pt-6">{children}</main>

      <footer className="border-t border-devr-elements-borderColor">
        <div className="mx-auto flex w-full max-w-[1080px] flex-wrap items-center justify-between gap-3 px-5 py-6 text-[13px] text-devr-elements-textTertiary">
          <span>
            © {new Date().getFullYear()} {BRAND.name} · {BRAND.domain}
          </span>
          <span className="flex gap-1">
            {NAV.map((item) => (
              <a key={item.href} href={item.href} className={linkClass}>
                {item.label}
              </a>
            ))}
          </span>
        </div>
      </footer>
    </div>
  );
}
