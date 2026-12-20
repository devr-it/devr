import { useId, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** Shared look for every text control (Input, Textarea, Select, DateInput). */
export const controlClass =
  'w-full rounded-lg border border-border bg-surface px-3 text-[15px] text-foreground shadow-soft transition placeholder:text-muted/70 hover:border-foreground/20 focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-60 aria-[invalid=true]:border-danger aria-[invalid=true]:focus:ring-danger/15 sm:text-sm';

export interface FieldProps {
  label?: ReactNode;
  hint?: ReactNode;

  /** Shown under the control in red and read out by screen readers. */
  error?: string | null;
  className?: string;
}

interface Props extends FieldProps {
  children: (control: { id: string; 'aria-invalid'?: true; 'aria-describedby'?: string }) => ReactNode;
}

/** Label, control, then hint or inline error, wired together for screen readers. */
export function Field({ label, hint, error, className, children }: Props) {
  const id = useId();
  const note = error || hint ? `${id}-note` : undefined;

  return (
    <div className={cn('space-y-1.5', className)}>
      {label && (
        <label htmlFor={id} className="block text-sm font-medium text-foreground">
          {label}
        </label>
      )}
      {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': note })}
      {note && (
        <p id={note} role={error ? 'alert' : undefined} className={cn('text-[13px]', error ? 'text-danger' : 'text-muted')}>
          {error || hint}
        </p>
      )}
    </div>
  );
}
