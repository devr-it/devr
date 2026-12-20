/*
 * The request-specific part of the system prompt, which the route builds and
 * stream-text places in the cached context layer. Ordered from the least to
 * the most likely to change between turns.
 */

export interface GuidancePieces {
  /** The team library: selected design system and skills. */
  library?: string;

  /** "Skills in your Hub": every skill the builder may load with use_skill. */
  skillsHub?: string;

  /** The stack and first-build or follow-up framing from the start screen. */
  brief?: string;

  /** Project memory (devr.md): goal, decisions and the task list. */
  memory?: string;

  /** Spoken-reply guidance when the person talks by voice. */
  voice?: string;
}

/** The pieces joined by blank lines, or undefined when there are none. */
export function composeGuidance(pieces: GuidancePieces): string | undefined {
  const text = [pieces.library, pieces.skillsHub, pieces.brief, pieces.memory, pieces.voice]
    .filter((piece): piece is string => typeof piece === 'string' && piece.length > 0)
    .join('\n\n');

  return text || undefined;
}
