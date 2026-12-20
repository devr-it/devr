import { atom as store } from 'nanostores';
import type { IChatMetadata } from '~/lib/persistence/storage/types';

// Runtime tools read this identity without opening chat storage or importing React.
/** Record id of the chat on screen. */
export const chatId = store<string | undefined>(undefined);

/** Title of the chat on screen. */
export const description = store<string | undefined>(undefined);

/** Repository origin of the chat on screen, for chats cloned from git. */
export const chatMetadata = store<IChatMetadata | undefined>(undefined);
