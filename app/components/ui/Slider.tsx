import { motion } from 'framer-motion';
import { memo, type ReactNode } from 'react';
import { classNames } from '~/utils/classNames';
import { PANEL_EASE } from '~/utils/motion';

interface Choice<T> {
  value: T;
  text: string;
}

/** The choices a segmented switch offers, in display order: left, optional middle, right, then any extras. */
export type SliderOptions<T> = {
  left: Choice<T>;
  middle?: Choice<T>;
  right: Choice<T>;
  extra?: Choice<T>[];
};

type SegmentedProps<T> = {
  selected: T;
  options: SliderOptions<T>;
  setSelected?: (next: T) => void;
};

function inOrder<T>({ left, middle, right, extra = [] }: SliderOptions<T>): Choice<T>[] {
  return [left, ...(middle ? [middle] : []), right, ...extra];
}

/** A pill-shaped segmented control; the highlight glides to the picked segment. */
function SegmentedSwitch<T>({ selected, options, setSelected }: SegmentedProps<T>) {
  return (
    <div className="p-1 gap-1 flex flex-wrap shrink-0 items-center rounded-full overflow-hidden bg-devr-elements-background-depth-1">
      {inOrder(options).map((choice) => (
        <Segment
          key={String(choice.value)}
          active={choice.value === selected}
          onPick={() => setSelected?.(choice.value)}
        >
          {choice.text}
        </Segment>
      ))}
    </div>
  );
}

/* memo() drops the type parameter, so it is put back here. */
export const Slider = memo(SegmentedSwitch) as typeof SegmentedSwitch;

const segmentTone = {
  on: 'text-devr-elements-item-contentAccent',
  off: 'text-devr-elements-item-contentDefault hover:text-devr-elements-item-contentActive',
};

const Segment = memo((props: { active: boolean; onPick: () => void; children: ReactNode }) => {
  const { active, onPick, children } = props;

  return (
    <button
      onClick={onPick}
      className={classNames(
        'relative rounded-full px-2.5 py-0.5 text-sm bg-transparent',
        active ? segmentTone.on : segmentTone.off,
      )}
    >
      <span className="z-10 relative">{children}</span>
      {active ? (
        <motion.span
          layoutId="pill-tab"
          className="absolute inset-0 z-0 rounded-full bg-devr-elements-item-backgroundAccent"
          transition={{ ease: PANEL_EASE, duration: 0.2 }}
        />
      ) : null}
    </button>
  );
});
