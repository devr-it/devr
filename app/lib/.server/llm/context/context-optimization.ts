type ContextOptions = {
  enabled?: boolean;
  agentLoopEnabled: boolean;
  isInitialTemplateRequest: boolean;
  hasFiles: boolean;
};

export function shouldOptimizeRequestContext({
  enabled,
  agentLoopEnabled,
  isInitialTemplateRequest,
  hasFiles,
}: ContextOptions) {
  return enabled === true && hasFiles && !(agentLoopEnabled || isInitialTemplateRequest);
}

/** Keep at least three entries, extending to include a long tool exchange in full. */
export function getRecentChatStart(chat: readonly { role: string }[]) {
  const request = chat.findLastIndex(({ role }) => role === 'user');
  const window = Math.max(0, chat.length - 3);

  return request < 0 ? window : Math.min(request, window);
}
