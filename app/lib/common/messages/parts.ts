/** States a tool part moves through in the parts shape. */
export type ToolState =
  | 'input-streaming'
  | 'input-available'
  | `approval-${'requested' | 'responded'}`
  | `output-${'available' | 'error' | 'denied'}`;

/** v4 tool-call stages, each mapped onto its parts-shape state. */
export const V4_STAGE_TO_STATE = Object.freeze({
  ['partial-call' as const]: 'input-streaming' as const,
  ['call' as const]: 'input-available' as const,
  ['result' as const]: 'output-available' as const,
}) satisfies Record<string, ToolState>;

export type V4Stage = keyof typeof V4_STAGE_TO_STATE;

/** A single part, in either shape. */
export type AnyPart = { [field: string]: any };

/**
 * Any message the app may be holding: parts shape, v4 shape, or both at once
 * (see createMessage). All accessors below take this.
 */
type LooseField = 'content' | 'parts' | 'reasoning' | 'metadata' | 'annotations' | 'toolInvocations';

export type AnyMessage = Partial<
  Record<'id' | 'role', string> & Record<LooseField | 'experimental_attachments', unknown>
>;

/* ======================================================================== */
/* Helpers                                                                   */
/* ======================================================================== */

export const objectOrUndefined = (value: unknown): AnyPart | undefined =>
  typeof value === 'object' && value !== null ? (value as AnyPart) : undefined;

/** Like objectOrUndefined, but arrays do not count. */
export const plainOrUndefined = (value: unknown): AnyPart | undefined =>
  Array.isArray(value) ? undefined : objectOrUndefined(value);

export const onlyStrings = (list: unknown[]) => list.filter((item): item is string => typeof item === 'string');

/** v4 kept bare base64; turn it into a data URL unless it already is one. */
export const toDataUrl = (mediaType: string, payload: string) =>
  payload.startsWith('data:') ? payload : `data:${mediaType};base64,${payload}`;
