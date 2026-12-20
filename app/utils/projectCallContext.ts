/** Identifies which project a tool call was started against. */
export interface ProjectCallContext {
  generation: number;
  chatId?: string;
}

const sameProject = (a: ProjectCallContext, b: ProjectCallContext) =>
  a.generation === b.generation && a.chatId === b.chatId;

/*
 * The only legitimate change while a call is in flight: an unsaved chat gets
 * its id on first save, which bumps the generation by exactly one. A user
 * switching chats in that moment does not count.
 */
const isFirstSave = (from: ProjectCallContext, to: ProjectCallContext, switchedChat: boolean) =>
  !switchedChat && from.chatId === undefined && to.chatId !== undefined && to.generation - from.generation === 1;

/**
 * The project a tool call may still act on: the one it was issued in, or the
 * live one when all that happened is the chat's first save. Undefined when the
 * project has moved on, so the call's result must be dropped.
 */
export function callTarget(call: {
  issued?: ProjectCallContext;
  live: ProjectCallContext;
  switchedChat: boolean;
}): ProjectCallContext | undefined {
  const { issued, live, switchedChat } = call;

  if (!issued || sameProject(issued, live)) {
    return issued;
  }

  return isFirstSave(issued, live, switchedChat) ? live : undefined;
}
