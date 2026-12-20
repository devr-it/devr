/**
 * Newer Claude models reject a forced tool choice ("any" or a named tool) with
 * a 400. The agent loop steers those models through its step guidance instead,
 * so a forced choice is relaxed to "auto" for them.
 */
const NO_FORCED_TOOL_CHOICE = /claude-(?:opus|sonnet)-5[-.]5|claude-(?:fable|mythos)-5[-.][12]/i;

export function rejectsForcedToolChoice(modelName: string): boolean {
  return NO_FORCED_TOOL_CHOICE.test(modelName);
}

export function relaxToolChoice<T extends { toolChoice?: unknown }>(step: T, modelName: string): T {
  if (!step || !rejectsForcedToolChoice(modelName)) {
    return step;
  }

  const choice = step.toolChoice;
  const forced = choice === 'required' || (typeof choice === 'object' && choice !== null);

  return forced ? { ...step, toolChoice: 'auto' } : step;
}
