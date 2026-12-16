import type { MouseEventHandler } from 'react';

const LABEL = 'Open workbench';

/* Floats under the header, top right, while the workbench is closed on a chat that has one. */
const PLACEMENT = 'fixed right-6 top-[calc(var(--header-height)+1.2rem)] z-workbench';

const SURFACE =
  'rounded-md border border-devr-elements-borderColor bg-devr-elements-background-depth-2 shadow-sm hover:bg-devr-elements-background-depth-3';

const CONTENT = 'flex items-center gap-2 px-3 py-2 text-sm text-devr-elements-textPrimary transition-colors';
const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-500';

type ReopenProps = { onClick: MouseEventHandler<HTMLButtonElement> };

export function WorkbenchReopenButton(props: ReopenProps) {
  return (
    <button
      type="button"
      title={LABEL}
      aria-label={LABEL}
      className={[PLACEMENT, SURFACE, CONTENT, FOCUS].join(' ')}
      onClick={props.onClick}
    >
      <span aria-hidden="true" className="i-ph:sidebar-simple text-base" />
      {LABEL}
    </button>
  );
}
