import { useStore as useAtom } from '@nanostores/react';
import type { MouseEvent } from 'react';
import type { TerminalContextAttachment as Capture, TerminalContextKind } from '~/lib/stores/terminal/terminalContext';
import { removeTerminalContext, terminalContextAttachments } from '~/lib/stores/terminal/terminalContext';

/** How each kind of captured terminal text is named in the chip. */
function kindName(kind: TerminalContextKind): string {
  switch (kind) {
    case 'selection':
      return kind;
    case 'last-lines':
      return 'recent output';
    case 'session':
      return 'session output';
    case 'command':
      return 'command output';
    default:
      return 'failed command';
  }
}

const DIVIDER = 'border-t border-devr-elements-borderColor px-2.5 py-2';

function summaryText(item: Capture) {
  const tokens = item.tokenEstimate.toLocaleString();

  return `${item.terminalName} · ${kindName(item.kind)} · ${item.lineCount} lines · ~${tokens} tokens`;
}

function TerminalChip({ item }: { item: Capture }) {
  const drop = (event: MouseEvent) => {
    // Keep the click from toggling the <details> it sits in.
    event.preventDefault();
    removeTerminalContext(item.id);
  };

  return (
    <details className="group text-xs text-devr-elements-textSecondary bg-devr-elements-background-depth-3 border border-devr-elements-borderColor rounded-md">
      <summary className="list-none cursor-pointer flex items-center gap-2 py-2 px-2.5">
        <div className="text-base text-devr-elements-textTertiary i-ph:terminal-window" />
        <span className="flex-1 min-w-0 truncate">{summaryText(item)}</span>
        <span className="text-xs i-ph:caret-down group-open:rotate-180" />
        <button
          type="button"
          onClick={drop}
          aria-label={`Remove ${item.terminalName} terminal context`}
          title="Remove terminal context"
          className="p-1 rounded text-devr-elements-textTertiary hover:text-devr-elements-textPrimary hover:bg-devr-elements-item-backgroundActive"
        >
          <span aria-hidden="true" className="i-ph:x" />
        </button>
      </summary>
      {item.command ? (
        <div className={`${DIVIDER} font-mono text-devr-elements-textPrimary`}>
          $ {item.command}
          {item.exitCode === undefined ? null : ` (exit ${item.exitCode})`}
        </div>
      ) : null}
      <pre className={`${DIVIDER} font-mono text-[11px] whitespace-pre-wrap break-words overflow-auto max-h-48`}>
        {item.text}
      </pre>
    </details>
  );
}

/** Terminal output the person attached to the next message, one expandable chip each. */
export const TerminalContextAttachments = () => {
  const captures = useAtom(terminalContextAttachments);

  return captures.length ? (
    <div className="mx-1.5 mb-2 flex flex-col gap-1">
      {captures.map((capture) => (
        <TerminalChip key={capture.id} item={capture} />
      ))}
    </div>
  ) : null;
};
