import type { ReactNode } from 'react';
import { classNames } from '~/utils/classNames';

/*
 * The Studio's empty state: a small stacked-card illustration around one
 * icon, a short title, one helpful sentence and at most two actions.
 */
export function StudioEmptyState({
  icon,
  title,
  children,
  actions,
  className,
  compact = false,
}: {
  icon: string;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
  compact?: boolean;
}) {
  return (
    <div
      className={classNames(
        'sy-page flex flex-col items-center text-center',
        compact ? 'py-8' : 'py-16 sm:py-20',
        className,
      )}
    >
      <div aria-hidden="true" className={classNames('relative', compact ? 'mb-4 h-16 w-20' : 'mb-6 h-24 w-32')}>
        <span
          className={classNames(
            'absolute left-0 rounded-[14px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[var(--studio-shadow-sm)] -rotate-[8deg]',
            compact ? 'top-3 h-11 w-12' : 'top-5 h-16 w-[72px]',
          )}
        >
          <span className="absolute left-2.5 top-3 h-1.5 w-6 rounded-full bg-devr-elements-background-depth-3" />
          <span className="absolute left-2.5 top-6 h-1.5 w-9 rounded-full bg-devr-elements-background-depth-3" />
        </span>
        <span
          className={classNames(
            'absolute right-0 rounded-[14px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[var(--studio-shadow-sm)] rotate-[8deg]',
            compact ? 'top-3 h-11 w-12' : 'top-5 h-16 w-[72px]',
          )}
        >
          <span className="absolute right-2.5 top-3 h-1.5 w-6 rounded-full bg-devr-elements-background-depth-3" />
          <span className="absolute right-2.5 top-6 h-1.5 w-9 rounded-full bg-devr-elements-background-depth-3" />
        </span>
        <span
          className={classNames(
            'absolute left-1/2 top-0 flex -translate-x-1/2 items-center justify-center rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[var(--studio-shadow-md)]',
            compact ? 'h-14 w-14' : 'h-[76px] w-[76px] rounded-[20px]',
          )}
        >
          <span
            className={classNames(icon, compact ? 'text-[24px]' : 'text-[32px]', 'text-devr-elements-textPrimary')}
          />
        </span>
      </div>
      <h2
        className={classNames(
          'font-semibold tracking-[-0.02em] text-devr-elements-textPrimary',
          compact ? 'text-[15px]' : 'text-[19px]',
        )}
      >
        {title}
      </h2>
      {children ? (
        <div className="mt-1.5 max-w-[400px] text-[14px] leading-relaxed text-devr-elements-textSecondary">
          {children}
        </div>
      ) : null}
      {actions ? <div className="mt-6 flex flex-wrap items-center justify-center gap-2">{actions}</div> : null}
    </div>
  );
}

export const studioPrimaryAction =
  'inline-flex h-10 items-center gap-1.5 rounded-[12px] bg-accent-500 px-4 text-[14px] font-medium text-onaccent shadow-[var(--studio-shadow-sm)] transition-colors hover:bg-accent-600 active:scale-[0.98]';

export const studioSecondaryAction =
  'inline-flex h-10 items-center gap-1.5 rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-4 text-[14px] font-medium text-devr-elements-textPrimary transition-colors hover:bg-devr-elements-background-depth-3 active:scale-[0.98]';
