import type { SelectHTMLAttributes } from 'react';
import { classNames } from '~/utils/classNames';

/** A native select in Devr's rounded look with its own chevron: filters, the role control, choosing a person. */
export function PillSelect({
  className,
  wide = false,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { wide?: boolean }) {
  return (
    <span className={classNames('relative inline-flex min-w-0', wide && 'w-full', className)}>
      <select
        {...props}
        className={classNames(
          'w-full min-w-0 cursor-pointer appearance-none truncate border border-devr-elements-borderColor bg-devr-elements-background-depth-1 pl-3.5 pr-8 font-medium text-devr-elements-textPrimary outline-none transition-[border-color,box-shadow,background-color] duration-200',
          'hover:bg-devr-elements-background-depth-2 focus:border-accent-500 focus:shadow-[var(--studio-focus-ring)] disabled:cursor-not-allowed disabled:opacity-60',
          wide ? 'h-10 rounded-[10px] text-[14px] font-normal' : 'h-9 rounded-full text-[13px]',
        )}
      />
      <span
        aria-hidden="true"
        className="i-ph:caret-down pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-devr-elements-textTertiary"
      />
    </span>
  );
}
