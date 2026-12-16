interface ContextTrimFlags {
  enabled: boolean | undefined;
  agentLoopEnabled: boolean;
  isInitialTemplateRequest: boolean;
  hasFiles: boolean;
}

/**
 * Decides whether the server should pre-select files and summarise history
 * before the model call. Agent-loop turns skip it: the agent reads files on its
 * own, and a summary would overwrite the exact tool transcript it relies on.
 */
export function shouldOptimizeRequestContext(flags: ContextTrimFlags): boolean {
  if (!flags.enabled || !flags.hasFiles) {
    return false;
  }

  return !flags.agentLoopEnabled && !flags.isInitialTemplateRequest;
}

/** How many trailing turns are always sent verbatim. */
const TAIL_SIZE = 3;

/**
 * Index of the first message kept verbatim. Normally the last three turns, but
 * pulled back to the newest user turn so a request never loses the tool calls
 * and results that follow it.
 */
export function getRecentChatStart(messages: ReadonlyArray<{ role: string }>) {
  const tailStart = messages.length > TAIL_SIZE ? messages.length - TAIL_SIZE : 0;

  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role === 'user') {
      return index < tailStart ? index : tailStart;
    }
  }

  return tailStart;
}
