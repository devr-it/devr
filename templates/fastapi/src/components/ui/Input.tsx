import { forwardRef, type InputHTMLAttributes, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { controlClass, Field, type FieldProps } from './Field';

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'className'>, FieldProps {
  /** An icon inside the field on the left, such as <Search />. */
  leading?: ReactNode;

  /** Something inside the field on the right, such as a show-password button. */
  trailing?: ReactNode;
}

/** Text input with its label, hint and inline error: <Input label="Email" error={errors.email} />. */
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, hint, error, className, leading, trailing, ...props },
  ref,
) {
  return (
    <Field label={label} hint={hint} error={error} className={className}>
      {(control) => (
        <div className="relative">
          {leading && (
            <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted [&>svg]:h-4 [&>svg]:w-4">
              {leading}
            </span>
          )}
          <input
            ref={ref}
            {...control}
            {...props}
            className={cn(controlClass, 'h-10', leading && 'pl-9', trailing && 'pr-10')}
          />
          {trailing && <span className="absolute inset-y-0 right-1 flex items-center">{trailing}</span>}
        </div>
      )}
    </Field>
  );
});
