/** Public chat storage API. Keep UI consumers independent of the selected backend. */
export {
  type ChatDatabase,
  type TeamUserInfo,
  type ServerChatDatabase,
  type IChatMetadata,
  StoreRequestError,
  callStore,
  createChatFromMessages,
  createChatWithNextId,
  deleteById,
  deleteOwnServerChats,
  duplicateChat,
  forkChat,
  getAllChatRecords,
  getArchivedSnapshot,
  getMessages,
  getMessagesById,
  getMessagesByIdRaw,
  getMessagesByUrlId,
  getMessagesByUrlIdRaw,
  getSnapshot,
  getTeamDatabase,
  hasChats,
  isServerDatabase,
  migrateChatMessages,
  openDatabase,
  setMessages,
  setSnapshot,
  updateChatDescription,
  writeServerBackup,
} from './storage/db';
export { type ChatHistoryItem, type ChatHistoryEntry } from './storage/types';
export { db, getChatHistoryTitle, useChatHistory } from './history/useChatHistory';
export { chatId, description, chatMetadata } from '~/lib/stores/conversation/active-chat';
export { getCachedMessages, getCachedSnapshot, invalidateChatCache, prefetchChat } from './history/chatCache';
