import { useStore } from '@nanostores/react';
import { chatDocuments, removeChatDocument } from '~/lib/stores/conversation/chat-documents';

const ICONS = { text: 'i-ph:file-text', word: 'i-ph:file-doc', pdf: 'i-ph:file-pdf' } as const;

export const formatChars = (chars: number) =>
  chars >= 1000 ? `${Math.round(chars / 1000)}k characters` : `${chars} characters`;

/** Documents attached to the next message, shown under the chat box. */
export function DocumentChips() {
  const documents = useStore(chatDocuments);

  if (documents.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-wrap gap-1.5 px-3 pt-2.5" aria-label="Attached documents">
      {documents.map((document) => (
        <span
          key={document.id}
          className="inline-flex max-w-[260px] items-center gap-1.5 rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 py-1 pl-2 pr-1 text-[12.5px] text-devr-elements-textPrimary"
        >
          <span className={`${ICONS[document.kind]} shrink-0 text-[15px] text-devr-elements-textSecondary`} />
          <span className="truncate">{document.name}</span>
          <span className="shrink-0 text-[11px] text-devr-elements-textTertiary">
            {document.kind === 'pdf'
              ? `${Math.max(1, Math.round(document.chars / 1024))} KB`
              : formatChars(document.chars)}
          </span>
          <button
            type="button"
            aria-label={`Remove ${document.name}`}
            onClick={() => removeChatDocument(document.id)}
            className="flex h-5 w-5 items-center justify-center rounded-md bg-transparent text-devr-elements-textTertiary hover:text-devr-elements-textPrimary"
          >
            <span className="i-ph:x text-[11px]" />
          </button>
        </span>
      ))}
    </div>
  );
}
