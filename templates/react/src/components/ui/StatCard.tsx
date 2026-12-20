import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { TrendingDown, TrendingUp } from 'lucide-react';
import { cn } from '../../lib/cn';

/** One headline number computed from real saved data, never a made-up figure. */
export function StatCard({
  label,
  value,
  icon: Icon,
  change,
  hint,
  className,
}: {
  label: string;
  value: ReactNode;
  icon?: LucideIcon;

  /** e.g. { value: '+12%', trend: 'up' } compared with the previous period. */
  change?: { value: string; trend: 'up' | 'down' };
  hint?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('rounded-xl border border-border bg-surface p-4 shadow-card sm:p-5', className)}>
      <div className="flex items-start justify-between gap-2">
        <p className="pt-1.5 text-sm font-medium leading-5 text-muted">{label}</p>
        {Icon && (
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary-ink">
            <Icon className="h-4 w-4" aria-hidden="true" />
          </span>
        )}
      </div>
      <p className="mt-3 text-2xl font-semibold sm:text-[28px] leading-none tracking-tight text-foreground tabular-nums">{value}</p>
      {(change || hint) && (
        <p className="mt-2 flex items-center gap-1.5 text-[13px] text-muted">
          {change && (
            <span className={cn('inline-flex items-center gap-0.5 font-medium', change.trend === 'up' ? 'text-success' : 'text-danger')}>
              {change.trend === 'up' ? <TrendingUp className="h-3.5 w-3.5" /> : <TrendingDown className="h-3.5 w-3.5" />}
              {change.value}
            </span>
          )}
          {hint}
        </p>
      )}
    </div>
  );
}
