import { useState, type ReactNode } from 'react';
import { classNames } from '~/utils/classNames';

interface ReasoningPanelProps {
  title: string;
  children?: ReactNode;
}

const frame = 'overflow-auto rounded-lg border border-devr-elements-borderColor bg-devr-elements-background-depth-2';

const header =
  'flex items-center gap-4 p-4 rounded-lg border border-devr-elements-borderColor text-sm font-medium leading-5 text-devr-elements-textSecondary';

/** The model's reasoning, folded to one line until the reader clicks it open. */
export default function ThoughtBox({ title, children }: ReasoningPanelProps) {
  const [open, setOpen] = useState(false);

  return (
    <div
      className={classNames(
        frame,
        'shadow-md cursor-pointer transition-all duration-300',
        open ? 'max-h-96' : 'max-h-13',
      )}
      onClick={() => setOpen((was) => !was)}
    >
      <div className={header}>
        <span aria-hidden className="i-ph:brain-thin text-2xl" />
        <div>
          <span> {title}</span>
          {open ? null : <span className="text-devr-elements-textTertiary"> - Click to expand</span>}
        </div>
      </div>
      <div className={classNames('p-4 rounded-lg transition-opacity duration-300', open ? 'opacity-100' : 'opacity-0')}>
        {children}
      </div>
    </div>
  );
}
