import type { ElementInfo } from '~/components/workbench/Inspector';

/* Small notices and the Improve button that sit around the composer's prompt. */

type Action = (() => void) | undefined;

const pillButton = 'rounded-full bg-transparent hover:bg-accent-500/10';

/** Shown after "Improve" rewrote the draft: review it, undo it, or dismiss the note. */
export function ImprovedPromptNotice(props: { onUndo?: Action; onDismiss?: Action }) {
  return (
    <div className="mx-2 mt-1 mb-1 flex items-center justify-between gap-2 rounded-[12px] bg-accent-500/8 px-3 py-1.5 text-[12.5px] text-accent-700 dark:text-accent-300">
      <p className="inline-flex items-center gap-1.5">
        <span className="i-ph:magic-wand text-sm" />
        Prompt improved. Review it, then send.
      </p>
      <div className="flex items-center gap-1">
        <button type="button" className={`${pillButton} px-2 py-0.5 font-medium`} onClick={() => props.onUndo?.()}>
          Undo
        </button>
        <button type="button" aria-label="Dismiss" className={`${pillButton} p-1`} onClick={() => props.onDismiss?.()}>
          <span className="i-ph:x text-xs" />
        </button>
      </div>
    </div>
  );
}

/** The element picked in the preview's inspector, which the next message is about. */
export function InspectedElementBar({ element, onClear }: { element: ElementInfo; onClear?: Action }) {
  return (
    <div className="mx-1.5 flex items-center justify-between gap-2 rounded-lg rounded-b-none border border-b-none border-devr-elements-borderColor px-2.5 py-1 text-xs font-medium text-devr-elements-textPrimary">
      <p className="flex items-center gap-2 lowercase">
        <code className="mr-0.5 rounded-4px bg-accent-500 px-1.5 py-1 text-onaccent">{element.tagName}</code> selected
        for inspection
      </p>
      <button type="button" className="pointer-auto bg-transparent text-accent-500" onClick={() => onClear?.()}>
        Clear
      </button>
    </div>
  );
}

const improveLook =
  'inline-flex h-7 items-center gap-1 rounded-full border border-accent-500/30 bg-accent-500/8 px-2.5 text-xs text-accent-700 transition-colors hover:bg-accent-500/15 disabled:opacity-60 dark:text-accent-300';

interface ImproveButtonProps {
  improving?: boolean;
  disabled?: boolean;
  onClick?: Action;
}

/** "Improve": rewrites a rough idea into a clear spec. Visible once there is a draft. */
export function ImproveButton({ improving = false, disabled = false, onClick }: ImproveButtonProps) {
  const icon = improving ? 'i-svg-spinners:90-ring-with-bg' : 'i-ph:magic-wand';

  return (
    <button
      type="button"
      className={improveLook}
      title="Turn your idea into a clear, complete spec"
      disabled={improving || disabled}
      onClick={() => onClick?.()}
    >
      <span className={`${icon} text-sm`} />
      {improving ? 'Improving…' : 'Improve'}
    </button>
  );
}
