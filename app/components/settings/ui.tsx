import type { ReactNode } from 'react';
import { classNames } from '~/utils/classNames';

/*
 * Building blocks shared by every Settings section, so the page reads as one
 * calm, consistent surface in light and dark.
 */

export const focusRing =
  'outline-none focus-visible:ring-2 focus-visible:ring-accent-500/50 focus-visible:ring-offset-2 focus-visible:ring-offset-devr-elements-background-depth-1';

export const inputClass =
  'w-full h-10 rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3 text-[14px] text-devr-elements-textPrimary placeholder:text-devr-elements-textTertiary outline-none transition-shadow duration-200 focus:border-accent-500 focus:shadow-[var(--studio-focus-ring)] disabled:opacity-60 read-only:bg-devr-elements-background-depth-2 read-only:text-devr-elements-textSecondary';

export const primaryButton = classNames(
  'inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-accent-500 px-4 text-[13px] font-medium text-onaccent transition-colors hover:bg-accent-600 disabled:cursor-not-allowed disabled:opacity-50',
  focusRing,
);

export const secondaryButton = classNames(
  'inline-flex h-9 items-center justify-center gap-1.5 rounded-full border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-4 text-[13px] font-medium text-devr-elements-textPrimary transition-colors hover:bg-devr-elements-background-depth-2 disabled:cursor-not-allowed disabled:opacity-50',
  focusRing,
);

export const dangerButton = classNames(
  'inline-flex h-9 items-center justify-center gap-1.5 rounded-full border border-red-500/30 bg-transparent px-4 text-[13px] font-medium text-red-600 transition-colors hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-50 dark:text-red-400',
  focusRing,
);

export const quietButton = classNames(
  'inline-flex h-8 items-center justify-center gap-1.5 rounded-full bg-transparent px-3 text-[13px] font-medium text-devr-elements-textSecondary transition-colors hover:bg-devr-elements-background-depth-2 hover:text-devr-elements-textPrimary disabled:cursor-not-allowed disabled:opacity-50',
  focusRing,
);

export function SectionHeader({ title, description }: { title: string; description?: ReactNode }) {
  return (
    <header className="mb-6">
      <h1 className="text-[26px] font-semibold tracking-[-0.03em] text-devr-elements-textPrimary">{title}</h1>
      {description ? (
        <p className="mt-1 max-w-[60ch] text-[14px] leading-relaxed text-devr-elements-textSecondary">{description}</p>
      ) : null}
    </header>
  );
}

/** A titled group of rows on a card. */
export function Group({
  title,
  description,
  action,
  children,
  className,
}: {
  title?: string;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={classNames('mb-8', className)}>
      {title || action ? (
        <div className="mb-2.5 flex items-end justify-between gap-4 px-1">
          <div className="min-w-0">
            {title ? <h2 className="text-[15px] font-semibold text-devr-elements-textPrimary">{title}</h2> : null}
            {description ? <p className="mt-0.5 text-[13px] text-devr-elements-textSecondary">{description}</p> : null}
          </div>
          {action ? <div className="shrink-0">{action}</div> : null}
        </div>
      ) : null}
      <div className="overflow-hidden rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[var(--studio-shadow-sm)]">
        {children}
      </div>
    </section>
  );
}

/** One line in a group: label and help on the left, control on the right. */
export function Row({
  label,
  description,
  htmlFor,
  children,
  className,
}: {
  label: ReactNode;
  description?: ReactNode;
  htmlFor?: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={classNames(
        'flex flex-col gap-3 border-b border-devr-elements-borderColor px-5 py-4 last:border-b-0 sm:flex-row sm:items-center sm:justify-between',
        className,
      )}
    >
      <div className="min-w-0">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="text-[14px] font-medium text-devr-elements-textPrimary">
            {label}
          </label>
        ) : (
          <div className="text-[14px] font-medium text-devr-elements-textPrimary">{label}</div>
        )}
        {description ? <div className="mt-0.5 text-[13px] text-devr-elements-textSecondary">{description}</div> : null}
      </div>
      {children ? <div className="flex shrink-0 items-center gap-2">{children}</div> : null}
    </div>
  );
}

export function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) {
    return null;
  }

  return (
    <p id={id} role="alert" className="mt-1.5 text-[12.5px] text-red-600 dark:text-red-400">
      {message}
    </p>
  );
}

export type StatusTone = 'good' | 'bad' | 'neutral' | 'busy';

export function StatusPill({ tone, children }: { tone: StatusTone; children: ReactNode }) {
  return (
    <span
      className={classNames(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[12px] font-medium',
        tone === 'good' && 'bg-green-500/10 text-green-700 dark:text-green-400',
        tone === 'bad' && 'bg-red-500/10 text-red-700 dark:text-red-400',
        tone === 'neutral' && 'bg-devr-elements-background-depth-3 text-devr-elements-textSecondary',
        tone === 'busy' && 'bg-devr-elements-background-depth-3 text-devr-elements-textSecondary',
      )}
    >
      {tone === 'busy' ? (
        <span aria-hidden="true" className="i-svg-spinners:90-ring-with-bg h-3 w-3" />
      ) : (
        <span
          aria-hidden="true"
          className={classNames(
            'h-1.5 w-1.5 rounded-full',
            tone === 'good' && 'bg-green-500',
            tone === 'bad' && 'bg-red-500',
            tone === 'neutral' && 'bg-devr-elements-textTertiary',
          )}
        />
      )}
      {children}
    </span>
  );
}

/** Loading placeholder shaped like a group of rows (instead of a "Loading…" line). */
export function SkeletonRows({ rows = 3 }: { rows?: number }) {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="sy-fade mt-2 overflow-hidden rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1"
    >
      {Array.from({ length: rows }, (_, row) => (
        <div
          key={row}
          className="flex items-center gap-4 border-b border-devr-elements-borderColor px-4 py-4 last:border-b-0"
        >
          <div className="min-w-0 flex-1">
            <div className="sy-skeleton h-3.5" style={{ width: `${46 - (row % 3) * 8}%` }} />
            <div className="sy-skeleton mt-2 h-3" style={{ width: `${70 - (row % 3) * 10}%` }} />
          </div>
          <div className="sy-skeleton h-5 w-14 rounded-full" />
        </div>
      ))}
    </div>
  );
}
