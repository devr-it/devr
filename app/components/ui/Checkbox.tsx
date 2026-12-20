import * as Box from '@radix-ui/react-checkbox';
import Check from 'lucide-react/icons/check';
import { forwardRef, type ComponentPropsWithoutRef, type ElementRef } from 'react';
import { classNames } from '~/utils/classNames';

/* Outline when empty; filled with the accent colour (and a contrasting tick) when checked. */
const LOOK = [
  'peer w-4 h-4 shrink-0 rounded-sm border transition-colors bg-transparent dark:bg-transparent',
  'border-gray-400 dark:border-gray-600 disabled:opacity-50 disabled:cursor-not-allowed',
  'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent-500',
  'focus-visible:ring-offset-1 focus-visible:ring-offset-white dark:focus-visible:ring-offset-gray-950',
  'data-[state=checked]:text-onaccent',
  'data-[state=checked]:bg-accent-500 data-[state=checked]:border-accent-500',
  'dark:data-[state=checked]:bg-accent-500 dark:data-[state=checked]:border-accent-500',
].join(' ');

/** A themed checkbox; takes every Radix checkbox prop. */
const Checkbox = forwardRef<ElementRef<typeof Box.Root>, ComponentPropsWithoutRef<typeof Box.Root>>(
  ({ className, ...rest }, ref) => {
    return (
      <Box.Root ref={ref} className={classNames(LOOK, className)} {...rest}>
        <Box.Indicator className="flex items-center justify-center text-current">
          <Check className="w-3 h-3" />
        </Box.Indicator>
      </Box.Root>
    );
  },
);

export { Checkbox };
