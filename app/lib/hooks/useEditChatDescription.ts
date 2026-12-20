/*
 * Renaming a chat in place: the title in the header (the open chat) and the
 * titles in the history sidebar (any chat, by id).
 */
import { useStore } from '@nanostores/react';
import { atom } from 'nanostores';
import * as React from 'react';
import { toast as notify } from 'react-toastify';
import { checkDescription } from './chat-description';
import * as store from '~/lib/persistence';
import { createScopedLogger as scopedLogger } from '~/utils/logger';

const log = scopedLogger('EditChatDescription');

/** Read in place of the open chat's id when the caller names a chat, so the hook order stays the same. */
const unusedChatId = atom<string | undefined>(undefined);

const NOTICE = {
  noStorage: 'Chat persistence is not available',
  noChat: 'Chat Id is not available',
  saved: 'Chat description updated successfully',
  failed: (reason: string) => `Failed to update chat description: ${reason}`,
};

/** Which chat to rename and how; every field may be left out. */
type EditChatDescriptionOptions = Partial<{
  /** The saved title; defaults to the open chat's. */
  initialDescription: string;

  /** The chat to rename; defaults to the open chat. */
  customChatId: string;

  /** Also update the open chat's title in the header. */
  syncWithGlobalStore: boolean;
}>;

type InputEvent = React.ChangeEvent<HTMLInputElement>;
type InputKeyEvent = React.KeyboardEvent<HTMLInputElement>;
type Settle = () => Promise<void>;

/** What the title editor hands back to its input. */
type EditChatDescriptionHook = {
  editing: boolean;
  currentDescription: string;
  toggleEditMode(): void;
  handleChange(event: InputEvent): void;
  handleBlur: Settle;
  handleSubmit(event: React.FormEvent): Promise<void>;
  handleKeyDown(event: InputKeyEvent): Promise<void>;
};

/** The stored title of `id`, or `fallback` when storage is missing or unreadable. */
async function storedTitle(id: string | undefined, fallback: string) {
  const database = store.db;

  if (!database || !id) {
    return fallback;
  }

  try {
    const record = await store.getMessagesById(database, id);
    return record?.description || fallback;
  } catch (cause) {
    log.warn('Could not read the saved chat title', cause);
    return fallback;
  }
}

export function useEditChatDescription(options: EditChatDescriptionOptions): EditChatDescriptionHook {
  const saved = options.initialDescription ?? store.description.get()!;
  const { customChatId: namedChat, syncWithGlobalStore: alsoHeader } = options;

  const openId = useStore(namedChat ? unusedChatId : store.chatId);
  const chat = namedChat || openId;

  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState(saved);

  React.useEffect(() => setDraft(saved), [saved]);

  const stopEditing = () => setEditing(false);

  /** Leaves editing, showing the stored title (another tab may have renamed the chat meanwhile). */
  const handleBlur = React.useCallback(async () => {
    setDraft(await storedTitle(chat, saved));
    stopEditing();
  }, [chat, saved]);

  const persist = async (title: string) => {
    const database = store.db;

    if (!database) {
      notify.error(NOTICE.noStorage);
      return false;
    }

    if (!chat) {
      notify.error(NOTICE.noChat);
      return false;
    }

    try {
      await store.updateChatDescription(database, chat, title);
      store.invalidateChatCache();
      setDraft(title);

      if (alsoHeader) {
        store.description.set(title);
      }

      notify.success(NOTICE.saved);
    } catch (cause) {
      setDraft(saved);
      notify.error(NOTICE.failed((cause as Error).message));
    }

    return true;
  };

  const handleSubmit = async (event: React.FormEvent) => {
    const verdict = checkDescription(draft, saved);
    event.preventDefault();

    switch (verdict.kind) {
      case 'unchanged':
        stopEditing();
        break;
      case 'invalid':
        notify.error(verdict.message);
        break;
      default:
        if (await persist(verdict.description)) {
          stopEditing();
        }
    }
  };

  return {
    editing,
    currentDescription: draft,
    toggleEditMode: React.useCallback(() => setEditing((was) => !was), []),
    handleChange: React.useCallback((event: InputEvent) => setDraft(event.target.value), []),
    handleBlur,
    handleSubmit,
    handleKeyDown: async (event: InputKeyEvent) => {
      if (event.key === 'Escape') {
        await handleBlur();
      }
    },
  };
}
