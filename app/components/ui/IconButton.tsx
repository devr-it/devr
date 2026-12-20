import { forwardRef, memo, type ButtonHTMLAttributes, type ForwardedRef, type JSX, type MouseEvent } from 'react';
import { classNames } from '~/utils/classNames';

type IconSize = keyof typeof GLYPH_SIZE;

/* Text size for the icon glyph; anything past xl gets 2xl. */
const GLYPH_SIZE = {
  sm: 'text-sm',
  md: 'text-md',
  lg: 'text-lg',
  xl: 'text-xl',
  xxl: 'text-2xl',
} as const;

type SharedProps = Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'title' | 'disabled' | 'className' | 'onClick'> & {
  size?: IconSize;

  /** Extra classes for the glyph, and for the whole button while it is disabled. */
  iconClassName?: string;
  disabledClassName?: string;
};

/* Either an icon class (drawn as a glyph) or custom children — never both. */
type IconButtonProps =
  | (SharedProps & { icon: string; children?: undefined })
  | (SharedProps & { icon?: undefined; children: string | JSX.Element | JSX.Element[] });

const BASE =
  'flex items-center rounded-md p-1 bg-transparent focus:outline-none disabled:cursor-not-allowed ' +
  'text-devr-elements-item-contentDefault enabled:hover:text-devr-elements-item-contentActive ' +
  'enabled:hover:bg-devr-elements-item-backgroundActive';

function IconButtonInner(props: IconButtonProps, ref: ForwardedRef<HTMLButtonElement>) {
  const { icon, size = 'xl', className, iconClassName, disabledClassName, disabled = false, title, onClick } = props;

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (!disabled) {
      onClick?.(event);
    }
  };

  return (
    <button
      ref={ref}
      title={title}
      disabled={disabled}
      onClick={handleClick}
      className={classNames(BASE, disabled && classNames('opacity-30', disabledClassName), className)}
    >
      {props.children || <div className={classNames(icon, GLYPH_SIZE[size] ?? GLYPH_SIZE.xxl, iconClassName)} />}
    </button>
  );
}

/** A small square toolbar button showing an icon (or custom content); accepts a ref. */
export const IconButton = memo(forwardRef(IconButtonInner));
