import { forwardRef, type TextareaHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';
import { controlClass, Field, type FieldProps } from './Field';

export type TextareaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'className'> & FieldProps;

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { label, hint, error, className, rows = 4, ...props },
  ref,
) {
  return (
    <Field label={label} hint={hint} error={error} className={className}>
      {(control) => (
        <textarea ref={ref} rows={rows} {...control} {...props} className={cn(controlClass, 'resize-y py-2.5 leading-6')} />
      )}
    </Field>
  );
});
