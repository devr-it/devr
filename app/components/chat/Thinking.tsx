import { type AnyMessage, getMessageParts, getToolState, isToolPart } from '~/lib/common/messages/conversation';

type Part = NonNullable<ReturnType<typeof getMessageParts>>[number];

const SETTLED_TOOL_STATES = new Set(['output-available', 'output-error', 'output-denied']);

/** Is this part still being produced? Unknown or missing pieces count as still coming. */
function stillComing(part: Part): boolean {
  switch (part.type) {
    case 'reasoning':
      return part.state !== 'done';
    case 'text':
      return typeof part.text !== 'string' || part.text.trim() === '';
    default:
      // A tool whose result is in means the model is now working out its next step.
      return SETTLED_TOOL_STATES.has(getToolState(part) ?? '');
  }
}

/**
 * True while a reply streams and nothing visible is arriving yet. Waiting for the
 * model's next step counts as thinking even when it exposes no reasoning text.
 */
export function isModelThinking(messages: AnyMessage[], isStreaming: boolean): boolean {
  if (!isStreaming) {
    return false;
  }

  const latest = messages.at(-1);

  if (!latest || latest.role !== 'assistant') {
    return true;
  }

  const all = getMessageParts(latest) ?? [];
  const stepBegins = all.findLastIndex((part) => part.type === 'step-start') + 1;

  const visible = all
    .slice(stepBegins)
    .filter((part) => part.type === 'reasoning' || part.type === 'text' || isToolPart(part));

  const newest = visible.at(-1);

  return newest === undefined || stillComing(newest);
}

const BrainIcon = () => <span aria-hidden="true" className="shrink-0 w-4 h-4 i-ph:brain" />;

/** "Thinking..." with animated dots, shown while the model has not produced anything yet. */
export function ThinkingIndicator() {
  return (
    <div
      aria-live="polite"
      role="status"
      className="py-2 flex items-center gap-2 text-sm text-devr-elements-textSecondary"
    >
      <BrainIcon />
      <span>
        Thinking
        <span aria-hidden="true" className="thinking-ellipsis">
          {['.', '.', '.'].map((dot, index) => (
            <span key={index}>{dot}</span>
          ))}
        </span>
      </span>
    </div>
  );
}

/** The model's reasoning, folded away under a "Thinking" heading. */
export function ThinkingDetails({ text }: { text: string }) {
  if (text.trim() === '') {
    return null;
  }

  return (
    <details className="text-sm text-devr-elements-textSecondary mb-2">
      <summary className="transition-colors cursor-pointer hover:text-devr-elements-textPrimary">
        <span className="align-middle inline-flex items-center gap-2">
          <BrainIcon />
          <span>Thinking</span>
        </span>
      </summary>
      <div className="pl-6 mt-2 max-h-64 overflow-y-auto leading-relaxed whitespace-pre-wrap break-words">{text}</div>
    </details>
  );
}
