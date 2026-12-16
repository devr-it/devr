import { forwardRef } from 'react';
import { Input, type InputProps } from './Input';

export interface DateInputProps extends Omit<InputProps, 'type' | 'value' | 'onChange'> {
  /** yyyy-mm-dd, or '' when empty. */
  value: string;
  onChange: (value: string) => void;

  /** Adds a "Today" shortcut. */
  today?: boolean;
}

const isoToday = () => new Date().toLocaleDateString('en-CA');

/** Date picker on the browser's own calendar (accessible and native on phones), with an optional Today shortcut. */
export const DateInput = forwardRef<HTMLInputElement, DateInputProps>(function DateInput(
  { value, onChange, today = false, ...props },
  ref,
) {
  return (
    <Input
      ref={ref}
      type="date"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      trailing={
        today ? (
          <button
            type="button"
            onClick={() => onChange(isoToday())}
            className="mr-8 rounded-md px-2 py-1 text-xs font-medium text-primary-ink hover:bg-primary/10"
          >
            Today
          </button>
        ) : undefined
      }
      {...props}
    />
  );
});
