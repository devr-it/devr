import { cva, type VariantProps } from 'class-variance-authority';
import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { classNames } from '~/utils/classNames';

const SHARED =
  'inline-flex items-center justify-center whitespace-nowrap rounded-md text-sm font-medium transition-colors ' +
  'disabled:opacity-50 disabled:pointer-events-none ' +
  'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-devr-elements-borderColor';

const HOVER_SURFACE = 'hover:bg-devr-elements-background-depth-2';
const PRIMARY_TEXT = 'text-devr-elements-textPrimary';

/** Class recipe for buttons: pick a `variant` (look) and a `size`. */
const buttonVariants = cva(SHARED, {
  variants: {
    variant: {
      default: `${PRIMARY_TEXT} bg-devr-elements-background ${HOVER_SURFACE}`,
      destructive: 'text-white bg-red-500 hover:bg-red-600',
      outline: [
        PRIMARY_TEXT,
        'bg-transparent border border-devr-elements-borderColor dark:border-devr-elements-borderColorActive',
        `${HOVER_SURFACE} hover:text-devr-elements-textPrimary`,
      ].join(' '),
      secondary: `${PRIMARY_TEXT} bg-devr-elements-background-depth-1 ${HOVER_SURFACE}`,
      ghost: 'hover:text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-1',
      link: `${PRIMARY_TEXT} hover:underline underline-offset-4`,
    },
    size: {
      default: 'px-4 py-2 h-9',
      sm: 'px-3 h-8 text-xs rounded-md',
      lg: 'px-8 h-10 rounded-md',
      icon: 'w-9 h-9',
    },
  },
  defaultVariants: { variant: 'default', size: 'default' },
});

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  _asChild?: boolean;
}

/** The app's general-purpose button. `_asChild` is accepted for compatibility and ignored. */
const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, _asChild: _unused = false, ...rest }, ref) => {
    return <button ref={ref} className={classNames(buttonVariants({ variant, size }), className)} {...rest} />;
  },
);

export { Button, buttonVariants };
