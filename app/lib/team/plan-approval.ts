/*
 * Plan mode: the AI decides whether the person approved the plan, in any
 * words or language. When they did, its reply carries the build action with
 * auto="true", and Devr starts building without another click.
 */

export type ImplementAction = { message: string; auto: boolean };

/** The "implement" quick action in a plan reply, if it has one. */
export function implementAction(assistantText: string): ImplementAction | null {
  for (const [tag] of assistantText.matchAll(/<devr-quick-action\b[^>]*>/g)) {
    if (/\btype="implement"/.test(tag)) {
      return {
        message: tag.match(/\bmessage="([^"]*)"/)?.[1]?.trim() || 'Build the plan above.',
        auto: /\bauto="true"/.test(tag),
      };
    }
  }

  return null;
}
