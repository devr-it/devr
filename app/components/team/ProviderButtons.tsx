import { OAUTH_PROVIDER_LABELS, type OAuthIntent, type OAuthProvider } from '~/lib/team/oauth';

/*
 * "Continue with Google" and "Continue with GitHub" on the sign-in and invite
 * pages, above the email form with an "or" divider. Plain links, so they work
 * before any client JS loads. Only the providers the server has set up are passed in.
 */

export function GoogleMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" className={className}>
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </svg>
  );
}

export function GitHubMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={className} fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

export function ProviderMark({ provider, className }: { provider: OAuthProvider; className?: string }) {
  return provider === 'google' ? <GoogleMark className={className} /> : <GitHubMark className={className} />;
}

const buttonClass =
  'flex h-11 w-full items-center justify-center gap-2.5 rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-4 text-[15px] font-medium text-devr-elements-textPrimary shadow-[0_1px_2px_rgba(0,0,0,0.06)] transition-colors duration-200 hover:bg-devr-elements-background-depth-2 focus-visible:outline-none focus-visible:shadow-[var(--studio-focus-ring)]';

/**
 * The start address for a provider: back to `next` afterwards, or accepting `invite`.
 * From /signup (Devr Cloud) the intent is "signup": a new organization when the email has no account.
 * "confirm" is for someone signed in who has to show it is them (handing over ownership).
 */
export function oauthStartHref(
  provider: OAuthProvider,
  options: { next?: string | null; invite?: string | null; intent?: OAuthIntent },
) {
  const params = new URLSearchParams();

  if (options.invite) {
    params.set('invite', options.invite);
  } else if (options.next && options.next !== '/') {
    params.set('next', options.next);
  }

  if (options.intent && options.intent !== 'signin' && !options.invite) {
    params.set('intent', options.intent);
  }

  const query = params.toString();

  return `/auth/${provider}${query ? `?${query}` : ''}`;
}

export function ProviderButtons({
  providers,
  next,
  invite,
  intent,
}: {
  providers: readonly OAuthProvider[];
  next?: string | null;
  invite?: string | null;
  intent?: 'signin' | 'signup';
}) {
  if (providers.length === 0) {
    return null;
  }

  return (
    <>
      <div className="flex flex-col gap-2.5">
        {providers.map((provider) => (
          <a key={provider} href={oauthStartHref(provider, { next, invite, intent })} className={buttonClass}>
            <ProviderMark provider={provider} className="h-[18px] w-[18px] shrink-0" />
            Continue with {OAUTH_PROVIDER_LABELS[provider]}
          </a>
        ))}
      </div>
      <div className="my-5 flex items-center gap-3" role="separator" aria-label="or">
        <span className="h-px flex-1 bg-devr-elements-borderColor" />
        <span className="text-[12px] uppercase tracking-[0.08em] text-devr-elements-textTertiary">or</span>
        <span className="h-px flex-1 bg-devr-elements-borderColor" />
      </div>
    </>
  );
}
