import { memo, type ReactNode } from 'react';
import { classNames } from '~/utils/classNames';

const BAR =
  'flex min-h-[34px] items-center gap-2 px-4 py-1 text-sm border-b border-devr-elements-borderColor ' +
  'bg-devr-elements-background-depth-2 text-devr-elements-textSecondary';

/** Thin title strip across the top of an editor or tool panel. */
export const PanelHeader = memo((props: { className?: string; children: ReactNode }) => {
  return <div className={classNames(BAR, props.className)}>{props.children}</div>;
});
