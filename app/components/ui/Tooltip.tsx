import * as Tip from '@radix-ui/react-tooltip';
import type { CSSProperties, PropsWithChildren, ReactElement, ReactNode } from 'react';
import { classNames as cx } from '~/utils/classNames';

type Side = 'top' | 'right' | 'bottom' | 'left';
type Align = 'start' | 'center' | 'end';

/* Shared look: a raised surface that fades and scales in, and back out on close. */
const SURFACE = 'text-devr-elements-textPrimary bg-devr-elements-background-depth-3';

const POP =
  'animate-in fade-in-0 zoom-in-95 ' +
  'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95';

/** Wraps one trigger and its bubble; every tooltip here has its own provider so it works anywhere. */
function Frame({ delay, trigger, children }: { delay: number; trigger: ReactNode; children: ReactNode }) {
  return (
    <Tip.Provider>
      <Tip.Root delayDuration={delay}>
        <Tip.Trigger asChild>{trigger}</Tip.Trigger>
        {children}
      </Tip.Root>
    </Tip.Provider>
  );
}

/** Look-and-placement knobs for the default tooltip; all optional. */
type BubbleTuning = Partial<{
  sideOffset: number;
  className: string;
  arrowClassName: string;
  tooltipStyle: CSSProperties;
  position: Side;
  maxWidth: number;
  delay: number;
}>;

type WithTooltipProps = BubbleTuning & {
  tooltip: ReactNode;

  /** The element the tooltip describes; it must accept a ref. */
  children: ReactElement;
};

/** The app's default tooltip: appears beside `children` on hover or keyboard focus. */
export default function WithTooltip(props: WithTooltipProps) {
  const { children, className, arrowClassName, tooltipStyle } = props;
  const { sideOffset: gap = 5, position = 'top', maxWidth = 250, delay = 0 } = props;
  const bubbleStyle: CSSProperties = { maxWidth, ...tooltipStyle };

  return (
    <Frame delay={delay} trigger={children}>
      <Tip.Portal>
        <Tip.Content
          side={position}
          sideOffset={gap}
          style={bubbleStyle}
          className={cx(
            SURFACE,
            'z-[2000] max-h-[300px] rounded-md shadow-lg select-none',
            'text-sm leading-tight px-2.5 py-1.5',
            POP,
            className,
          )}
        >
          <div className="break-words">{props.tooltip}</div>
          <Tip.Arrow className={cx('fill-devr-elements-background-depth-3', arrowClassName)} height={6} width={12} />
        </Tip.Content>
      </Tip.Portal>
    </Frame>
  );
}

type CompactTooltipProps = PropsWithChildren<{
  content: ReactNode;
  side?: Side;
  align?: Align;
  delayDuration?: number;
  className?: string;
}>;

/* Slides in from the side opposite the one it sits on. */
const SLIDE =
  'data-[side=top]:slide-in-from-bottom-2 data-[side=bottom]:slide-in-from-top-2 ' +
  'data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2';

const DARK_SURFACE = 'dark:text-devr-elements-textPrimary-dark dark:bg-devr-elements-background-depth-4';

/** A compact tooltip with a short delay, for dense toolbars. */
export function Tooltip(props: CompactTooltipProps) {
  const { content, children, className, side = 'top', align = 'center' } = props;
  const wait = props.delayDuration ?? 300;

  return (
    <Frame delay={wait} trigger={children}>
      <Tip.Content
        align={align}
        side={side}
        sideOffset={5}
        className={cx(
          SURFACE,
          DARK_SURFACE,
          'z-50 overflow-hidden rounded-md shadow-md text-xs px-3 py-1.5',
          POP,
          SLIDE,
          className,
        )}
      >
        {content}
        <Tip.Arrow className="fill-devr-elements-background-depth-3 dark:fill-devr-elements-background-depth-4" />
      </Tip.Content>
    </Frame>
  );
}
