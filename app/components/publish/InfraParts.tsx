import { useState, type ReactNode } from 'react';
import type { InfraStep, InfraSummary } from '~/lib/team/infra';

/* Small pieces shared by the Publish panel and the app's page. */

const GREEN = 'bg-green-500/12 text-green-700 dark:text-green-400';
const ACCENT = 'bg-accent-500/12 text-accent-700 dark:text-accent-300';

/** Pill background/text, and the dot shown before the label (busy shows a spinner instead). */
const PILL_TONES = {
  good: { pill: GREEN, dot: 'bg-green-500' },
  busy: { pill: ACCENT, dot: '' },
  bad: { pill: 'bg-red-500/12 text-red-700 dark:text-red-300', dot: 'bg-red-500' },
  idle: {
    pill: 'bg-devr-elements-background-depth-3 text-devr-elements-textSecondary',
    dot: 'bg-devr-elements-textTertiary',
  },
} as const;

export function StatusPill({ tone, label }: { tone: keyof typeof PILL_TONES; label: string }) {
  const look = PILL_TONES[tone];

  const marker =
    tone === 'busy' ? (
      <span aria-hidden="true" className="i-svg-spinners:90-ring-with-bg text-[10px]" />
    ) : (
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${look.dot}`} />
    );

  return (
    <span
      className={`inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2 text-[10.5px] font-semibold ${look.pill}`}
    >
      {marker}
      {label}
    </span>
  );
}

type StepState = InfraStep['state'];

const ROUND = 'flex h-5 w-5 items-center justify-center rounded-full';

/** Per state: the round marker, the label's text style, and the words screen readers hear. */
const STEP_LOOK: Record<StepState, { badge: ReactNode; text: string; spoken: string }> = {
  done: {
    badge: (
      <span className={`${ROUND} bg-green-500 text-[11px] text-white`}>
        <span aria-hidden="true" className="i-ph:check-bold" />
      </span>
    ),
    text: 'text-devr-elements-textPrimary',
    spoken: 'done',
  },
  active: {
    badge: (
      <span className={`${ROUND} bg-accent-500/15 text-accent-600 dark:text-accent-400`}>
        <span aria-hidden="true" className="i-svg-spinners:90-ring-with-bg text-[13px]" />
      </span>
    ),
    text: 'font-medium text-devr-elements-textPrimary',
    spoken: 'in progress',
  },
  failed: {
    badge: (
      <span className={`${ROUND} bg-red-500 text-[11px] text-white`}>
        <span aria-hidden="true" className="i-ph:exclamation-mark-bold" />
      </span>
    ),
    text: 'font-medium text-red-700 dark:text-red-300',
    spoken: 'needs attention',
  },
  waiting: {
    badge: <span aria-hidden="true" className="h-5 w-5 rounded-full border-2 border-devr-elements-borderColor" />,
    text: 'text-devr-elements-textTertiary',
    spoken: 'waiting',
  },
};

const withoutScheme = (url: string) => url.replace(/^https?:\/\//, '');

/** Creating your code repository → Setting up your database → Deploying → Live at <url>. */
export function StepList({ infra }: { infra: InfraSummary }) {
  const liveLink = infra.liveUrl ? (
    <>
      Live at{' '}
      <a
        href={infra.liveUrl}
        rel="noreferrer"
        target="_blank"
        className="font-medium text-accent-600 underline-offset-2 hover:underline dark:text-accent-400"
      >
        {withoutScheme(infra.liveUrl)}
      </a>
    </>
  ) : null;

  return (
    <ol aria-label="Publishing progress" className="space-y-2.5">
      {infra.steps.map(({ key, state, label }) => {
        const look = STEP_LOOK[state];
        const finishedLive = key === 'live' && state === 'done' && liveLink;

        return (
          <li key={key} className="flex items-center gap-2.5">
            {look.badge}
            <span className={`min-w-0 flex-1 truncate text-[13px] ${look.text}`}>
              {finishedLive || label}
              <span className="sr-only"> ({look.spoken})</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Briefly true after `flash()` is called; drives the copied tick. */
function useFlash(ms = 1500): [boolean, () => void] {
  const [on, setOn] = useState(false);

  const flash = () => {
    setOn(true);
    window.setTimeout(() => setOn(false), ms);
  };

  return [on, flash];
}

type UrlRowProps = { label: string; url: string | null; hint?: string; tone: 'live' | 'test' };

export function UrlRow({ label, url, hint, tone }: UrlRowProps) {
  const [justCopied, flash] = useFlash();
  const badge = tone === 'live' ? GREEN : ACCENT;

  return (
    <div className="flex items-center gap-3 py-2.5">
      <span
        className={`inline-flex h-6 min-w-11 items-center justify-center rounded-full px-2 text-[11px] font-semibold ${badge}`}
      >
        {label}
      </span>
      <div className="min-w-0 flex-1">
        {url ? (
          <a
            href={url}
            rel="noreferrer"
            target="_blank"
            className="block truncate text-[13px] font-medium text-devr-elements-textPrimary hover:text-accent-600 dark:hover:text-accent-400"
          >
            {withoutScheme(url)}
          </a>
        ) : (
          <span className="block text-[13px] text-devr-elements-textTertiary">Not ready yet</span>
        )}
        {hint && <span className="block text-[11.5px] text-devr-elements-textTertiary">{hint}</span>}
      </div>
      {url && (
        <button
          type="button"
          title="Copy link"
          aria-label={`Copy the ${label.toLowerCase()} address`}
          className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-transparent text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-2"
          onClick={() => void navigator.clipboard.writeText(url).then(flash)}
        >
          <span aria-hidden="true" className={justCopied ? 'i-ph:check text-green-500' : 'i-ph:copy'} />
        </button>
      )}
    </div>
  );
}

/** "just now", "12 min ago", "3 h ago", then a plain date after a day. */
export function ago(value: string | null) {
  if (!value) {
    return '';
  }

  const minutes = Math.round((Date.now() - Date.parse(value)) / 60_000);
  const hours = Math.round(minutes / 60);

  if (minutes < 1) {
    return 'just now';
  }

  if (minutes < 60) {
    return `${minutes} min ago`;
  }

  return hours < 24 ? `${hours} h ago` : new Date(value).toLocaleDateString();
}
