import { forwardRef, type SelectHTMLAttributes } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '../../lib/cn';
import { controlClass, Field, type FieldProps } from './Field';

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'className'>, FieldProps {
  options: Array<{ value: string; label: string }>;

  /** First, empty choice, such as "Choose a status". */
  placeholder?: string;
}

/** Native select (keyboard and phone friendly) styled like the other fields. */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { label, hint, error, className, options, placeholder, ...props },
  ref,
) {
  return (
    <Field label={label} hint={hint} error={error} className={className}>
      {(control) => (
        <div className="relative">
          <select ref={ref} {...control} {...props} className={cn(controlClass, 'h-10 appearance-none pr-9')}>
            {placeholder !== undefined && <option value="">{placeholder}</option>}
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-3 top-3 h-4 w-4 text-muted" aria-hidden="true" />
        </div>
      )}
    </Field>
  );
});
