interface RefreshState {
  chatChanged: boolean;
  currentMessageCount: number;
  storedMessageCount: number;
  hasAppliedInitialMessages: boolean;
}

/**
 * When stored history is re-read for the same chat, keep what is on screen
 * rather than replacing it: both sides already hold messages and the initial
 * load has happened. A different chat, or an empty side, takes the stored copy.
 */
export function shouldPreserveChatMessagesOnRefresh(state: RefreshState): boolean {
  if (state.chatChanged || !state.hasAppliedInitialMessages) {
    return false;
  }

  return state.currentMessageCount > 0 && state.storedMessageCount > 0;
}
