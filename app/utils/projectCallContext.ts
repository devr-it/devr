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
 * Decides whether a tool call that began in `origin` may still act on the
 * project now shown as `active`. Returns the context to use, or `undefined`
 * when the project has moved on and the call's result must be dropped.
 */
export function resolveProjectCallContext(
  origin: ProjectCallContext | undefined,
  active: ProjectCallContext,
  chatChanged: boolean,
): ProjectCallContext | undefined {
  if (origin === undefined) {
    return undefined;
  }

  if (sameProject(origin, active)) {
    return origin;
  }

  return isFirstSave(origin, active, chatChanged) ? active : undefined;
}
