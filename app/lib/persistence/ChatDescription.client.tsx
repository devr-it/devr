import { useStore } from '@nanostores/react';
import { TooltipProvider as Tips } from '@radix-ui/react-tooltip';
import Hint from '~/components/ui/Tooltip';
import { useEditChatDescription as useTitleEditor } from '~/lib/hooks';
import { useCanEdit } from '~/lib/hooks/useCanEdit';
import { description as savedTitle } from '~/lib/persistence';

const ICON_BUTTON = 'scale-110 hover:text-devr-elements-item-contentAccent';

/** Narrowest the title box gets; it grows about 8px per character beyond that. */
const MIN_INPUT_PX = 100;

/**
 * The chat's title in the header, with a pencil to rename it in place.
 * Nothing shows until the chat has a title.
 */
export function ChatDescription() {
  const title = useStore(savedTitle)!;
  const editor = useTitleEditor({ initialDescription: title, syncWithGlobalStore: true });
  const draft = editor.currentDescription;
  const canEdit = useCanEdit();

  if (!title) {
    return null;
  }

  if (!editor.editing) {
    return (
      <div className="flex justify-center items-center">
        {draft}
        {canEdit ? (
          <Tips>
            <Hint tooltip="Rename chat">
              <button
                type="button"
                aria-label="Rename chat"
                className={`ml-2 i-ph:pencil-fill ${ICON_BUTTON}`}
                onClick={(event) => {
                  event.preventDefault();
                  editor.toggleEditMode();
                }}
              />
            </Hint>
          </Tips>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex justify-center items-center">
      <form className="flex justify-center items-center" onSubmit={editor.handleSubmit}>
        <input
          autoFocus
          type="text"
          value={draft}
          onBlur={editor.handleBlur}
          onChange={editor.handleChange}
          onKeyDown={editor.handleKeyDown}
          style={{ width: `${Math.max(MIN_INPUT_PX, draft.length * 8)}px` }}
          className="w-fit mr-2 px-2 rounded text-devr-elements-textPrimary bg-devr-elements-background-depth-1"
        />
        <Tips>
          <Hint tooltip="Save title">
            <div className="p-2 rounded-md flex items-center justify-between bg-devr-elements-item-backgroundAccent">
              <button type="submit" className={`i-ph:check-bold ${ICON_BUTTON}`} onMouseDown={editor.handleSubmit} />
            </div>
          </Hint>
        </Tips>
      </form>
    </div>
  );
}
