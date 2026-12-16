import * as Toggle from '@radix-ui/react-switch';
import { memo } from 'react';
import { classNames } from '~/utils/classNames';

type ToggleProps = {
  className?: string;
  checked?: boolean;
  onCheckedChange?: (on: boolean) => void;
  'aria-label'?: string;
  id?: string;
  disabled?: boolean;
};

/* Track: neutral when off, accent when on. The knob slides right when checked. */
const TRACK = [
  'relative w-11 h-6 rounded-full cursor-pointer bg-devr-elements-button-primary-background',
  'data-[state=checked]:bg-devr-elements-item-contentAccent transition-colors ease-in-out duration-200',
  'disabled:cursor-not-allowed disabled:opacity-50',
  'focus-visible:outline-none focus-visible:ring-offset-2 focus-visible:ring-2 focus-visible:ring-blue-500',
].join(' ');

const KNOB = [
  'block w-5 h-5 rounded-full bg-white shadow-lg shadow-black/20 will-change-transform',
  'translate-x-0.5 data-[state=checked]:translate-x-[1.375rem] transition-transform ease-in-out duration-200',
].join(' ');

/** An on/off toggle. */
export const Switch = memo((props: ToggleProps) => {
  const { className, checked, onCheckedChange, id, disabled } = props;

  return (
    <Toggle.Root
      id={id}
      checked={checked}
      disabled={disabled}
      aria-label={props['aria-label']}
      onCheckedChange={(next) => onCheckedChange?.(next)}
      className={classNames(TRACK, className)}
    >
      <Toggle.Thumb className={KNOB} />
    </Toggle.Root>
  );
});
