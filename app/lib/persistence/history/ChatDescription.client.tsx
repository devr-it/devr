import { useStore } from '@nanostores/react';
import { TooltipProvider } from '@radix-ui/react-tooltip';
import Tooltip from '~/components/ui/Tooltip';
import { useEditChatDescription } from '~/lib/hooks';
import { useCanEdit } from '~/lib/hooks/useCanEdit';
import { description } from '~/lib/stores/conversation/active-chat';

const iconStyle = 'scale-110 hover:text-devr-elements-item-contentAccent';

export function ChatDescription() {
  const title = useStore(description);
  const writable = useCanEdit();
  const editor = useEditChatDescription({ initialDescription: title ?? '', syncWithGlobalStore: true });

  if (!title) {
    return null;
  }

  const draft = editor.currentDescription;

  if (writable && editor.editing) {
    return (
      <form className="flex items-center justify-center" onSubmit={editor.handleSubmit}>
        <input
          aria-label="Chat title"
          autoFocus
          value={draft}
          onChange={editor.handleChange}
          onKeyDown={editor.handleKeyDown}
          onBlur={editor.handleBlur}
          className="mr-2 px-2 rounded text-devr-elements-textPrimary bg-devr-elements-background-depth-1"
          style={{ width: Math.max(100, draft.length * 8) }}
        />
        <TooltipProvider>
          <Tooltip tooltip="Save title">
            <button
              aria-label="Save title"
              type="submit"
              className="p-2 rounded-md flex items-center bg-devr-elements-item-backgroundAccent"
              onMouseDown={(event) => event.preventDefault()}
            >
              <span className={'i-ph:check-bold ' + iconStyle} />
            </button>
          </Tooltip>
        </TooltipProvider>
      </form>
    );
  }

  return (
    <div className="flex items-center justify-center">
      {writable ? draft : title}
      {writable && (
        <TooltipProvider>
          <Tooltip tooltip="Rename chat">
            <button
              type="button"
              aria-label="Rename chat"
              className={'ml-2 i-ph:pencil-fill ' + iconStyle}
              onClick={(event) => {
                event.preventDefault();
                editor.toggleEditMode();
              }}
            />
          </Tooltip>
        </TooltipProvider>
      )}
    </div>
  );
}
