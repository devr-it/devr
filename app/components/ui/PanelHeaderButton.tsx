import { memo, type JSX, type MouseEvent } from 'react';
import { classNames } from '~/utils/classNames';

type Child = JSX.Element | string;

const BASE =
  'flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 bg-transparent text-devr-elements-item-contentDefault ' +
  'enabled:hover:bg-devr-elements-item-backgroundActive enabled:hover:text-devr-elements-item-contentActive ' +
  'disabled:cursor-not-allowed';

/** Small text+icon button that sits inside a panel header bar. */
export const PanelHeaderButton = memo(
  (props: {
    className?: string;
    disabledClassName?: string;
    disabled?: boolean;
    children: Child | Child[];
    onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  }) => {
    const off = props.disabled ?? false;
    const dimmed = off ? classNames('opacity-30', props.disabledClassName) : undefined;

    return (
      <button
        className={classNames(BASE, dimmed, props.className)}
        disabled={off}
        onClick={off ? undefined : props.onClick}
      >
        {props.children}
      </button>
    );
  },
);
