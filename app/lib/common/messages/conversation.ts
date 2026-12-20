import {
  type AnyMessage,
  type AnyPart,
  type ToolState,
  type V4Stage,
  V4_STAGE_TO_STATE,
  objectOrUndefined,
  onlyStrings,
  plainOrUndefined,
  toDataUrl,
} from './parts';
import { historicalName } from './tool-history';

export type { AnyMessage, AnyPart, ToolState } from './parts';

const textOf = (part: unknown): string | undefined => {
  const candidate = objectOrUndefined(part);
  return candidate?.type === 'text' && typeof candidate.text === 'string' ? candidate.text : undefined;
};

const partsArray = (message: AnyMessage): AnyPart[] => (Array.isArray(message.parts) ? message.parts : []);

const contentArray = (message: AnyMessage): AnyPart[] | undefined =>
  Array.isArray(message.content) ? message.content : undefined;

/** `parts` when non-empty, else v4 array `content`, else undefined. */
function partsOrContent(message: AnyMessage): AnyPart[] | undefined {
  const parts = partsArray(message);
  return parts.length ? parts : contentArray(message);
}

const stringContent = (message: AnyMessage) => (typeof message.content === 'string' ? message.content : '');

/* ======================================================================== */
/* Creating messages                                                         */
/* ======================================================================== */

/**
 * A message written in both shapes: `parts` for current readers, plus
 * `content` (and `annotations` for flags) for anything still reading v4.
 * Messages made in memory skip load-time migration, so they must be readable
 * both ways from the moment they exist.
 */
type NewMessage = { role: 'user' | 'assistant' | 'system'; text: string; id?: string; flags?: string[] };

export function createMessage(params: NewMessage): AnyMessage {
  const id = params.id ?? `msg-${Math.random().toString(36).slice(2, 10)}`;

  const created: AnyMessage = {
    id,
    role: params.role,
    content: params.text,
    parts: params.text ? [{ type: 'text', text: params.text }] : [],
  };

  if (params.flags?.length) {
    Object.assign(created, { metadata: { flags: params.flags }, annotations: params.flags });
  }

  return created;
}

/* ======================================================================== */
/* Text and reasoning                                                        */
/* ======================================================================== */

/**
 * Every text segment of the message, concatenated (no reasoning, no tools).
 * Looks at `parts`, then v4 array content, then v4 string content.
 */
export const getMessageText = (message: AnyMessage): string => {
  const parts = partsOrContent(message);

  if (parts === undefined) {
    return stringContent(message);
  }

  return parts.map((part) => textOf(part) ?? '').join('');
};

/**
 * Just the first text segment. The server looks there for a leading
 * `[Model: ...]` marker, which joining all segments could disturb.
 */
export const getFirstTextPart = (message: AnyMessage): string => {
  const parts = partsOrContent(message);

  if (parts === undefined) {
    return stringContent(message);
  }

  const first = parts.find((part) => textOf(part) !== undefined);

  return first === undefined ? '' : (textOf(first) as string);
};

/** `parts` when there are any, else v4 array content; undefined for a v4 message with string content. */
export const getMessageParts = (message: AnyMessage): AnyPart[] | undefined => partsOrContent(message);

/**
 * All reasoning, joined and trimmed, from `parts` and v4 array content; when
 * that is empty, the v4 top-level `reasoning` field.
 */
export const getReasoningText = (message: AnyMessage): string => {
  const pieces = [...partsArray(message), ...(contentArray(message) ?? [])]
    .filter((part) => objectOrUndefined(part)?.type === 'reasoning')
    .map((part) => [part.text, part.reasoning].find((value) => typeof value === 'string') ?? '');

  const fromParts = pieces.join('').trim();
  const fromField = message.reasoning;

  return fromParts || (typeof fromField === 'string' ? fromField : '');
};

/* ======================================================================== */
/* Tool parts                                                                */
/* ======================================================================== */

const TOOL_PREFIX = 'tool-';

/** Tool part in either shape: `tool-<name>`, `dynamic-tool`, or the v4 `tool-invocation`. */
export const isToolPart = (part: unknown): boolean => {
  const kind = objectOrUndefined(part)?.type;
  return typeof kind === 'string' && (kind === 'dynamic-tool' || kind.startsWith(TOOL_PREFIX));
};

export const getToolName = (part: unknown): string | undefined => {
  const candidate = objectOrUndefined(part);
  const wrapped = candidate?.toolInvocation?.toolName;

  if (wrapped) {
    return typeof wrapped === 'string' ? historicalName(wrapped) : wrapped;
  }

  const kind = candidate?.type;

  // "tool-invocation" is the v4 wrapper, not a tool named "invocation".
  if (typeof kind === 'string' && kind !== 'tool-invocation' && kind.startsWith(TOOL_PREFIX)) {
    return historicalName(kind.slice(TOOL_PREFIX.length));
  }

  return candidate?.toolName;
};

export const getToolCallId = (part: unknown): string | undefined => {
  const candidate = objectOrUndefined(part);
  return candidate === undefined ? undefined : (candidate.toolCallId ?? candidate.toolInvocation?.toolCallId);
};

/** The part's tool state, with v4 stages translated so callers only see one vocabulary. */
export const getToolState = (part: unknown): ToolState | undefined => {
  const candidate = objectOrUndefined(part);
  const raw: unknown = candidate?.state ?? candidate?.toolInvocation?.state;

  if (typeof raw === 'string') {
    return Object.hasOwn(V4_STAGE_TO_STATE, raw) ? V4_STAGE_TO_STATE[raw as V4Stage] : (raw as ToolState);
  }

  return undefined;
};

export const getToolInput = (part: unknown): unknown => {
  const candidate = objectOrUndefined(part);
  return candidate === undefined ? undefined : (candidate.input ?? candidate.toolInvocation?.args);
};

export const getToolOutput = (part: unknown): unknown => {
  const candidate = objectOrUndefined(part);
  return candidate === undefined ? undefined : (candidate.output ?? candidate.toolInvocation?.result);
};

const CALL_IN_PROGRESS = new Set<ToolState | undefined>(['input-streaming', 'input-available']);
const CALL_FINISHED = new Set<ToolState | undefined>(['output-available', 'output-error', 'output-denied']);

/** The call is under way: its input is streaming or complete, but there is no output yet. */
export const isToolCallPart = (part: unknown): boolean => CALL_IN_PROGRESS.has(getToolState(part));

/** The call has ended, in success, error or denial. */
export const isToolResultPart = (part: unknown): boolean => CALL_FINISHED.has(getToolState(part));

/* ======================================================================== */
/* File parts                                                                */
/* ======================================================================== */

export const isFilePart = (part: unknown): boolean => objectOrUndefined(part)?.type === 'file';

export const getFileMediaType = (part: unknown): string | undefined => {
  const candidate = objectOrUndefined(part);
  return candidate?.type === 'file' ? (candidate.mediaType ?? candidate.mimeType) : undefined;
};

/**
 * A URL for the file that `new URL()` will accept. v4 kept bare base64 in
 * `data`; that becomes a data URL when the media type is known.
 */
export const getFileUrl = (part: unknown): string | undefined => {
  const candidate = objectOrUndefined(part);

  if (candidate?.type !== 'file') {
    return undefined;
  }

  const payload: unknown = candidate.url ?? candidate.data;

  if (typeof payload !== 'string') {
    return undefined;
  }

  const mediaType = getFileMediaType(candidate);

  return mediaType ? toDataUrl(mediaType, payload) : payload;
};

/* ======================================================================== */
/* Flags and annotations                                                     */
/* ======================================================================== */

/**
 * String markers on a message such as `hidden` and `no-store`: from
 * `metadata.flags`, otherwise from the string entries of v4 `annotations`.
 */
export const getMessageFlags = (message: AnyMessage): string[] => {
  const fromMetadata = objectOrUndefined(message.metadata)?.flags;

  if (Array.isArray(fromMetadata)) {
    return onlyStrings(fromMetadata);
  }

  return Array.isArray(message.annotations) ? onlyStrings(message.annotations) : [];
};

export const hasMessageFlag = (message: AnyMessage, flag: string): boolean => getMessageFlags(message).includes(flag);

type Annotation = { type: string; value?: unknown; [key: string]: any };

/**
 * Structured annotations as `{ type, ...payload }`: from `data-<type>` parts,
 * otherwise from the object entries of v4 `annotations`. A payload that is not
 * a plain object is put under `value`.
 */
export const getMessageAnnotations = (message: AnyMessage): Annotation[] => {
  const fromParts: Annotation[] = [];

  for (const part of partsArray(message)) {
    const kind = part?.type;

    if (typeof kind === 'string' && kind.startsWith('data-')) {
      const type = kind.slice('data-'.length);
      const payload = plainOrUndefined(part.data);
      fromParts.push(payload ? { type, ...payload } : { type, value: part.data });
    }
  }

  if (fromParts.length > 0) {
    return fromParts;
  }

  const legacy = Array.isArray(message.annotations) ? (message.annotations as unknown[]) : [];

  return legacy.map(plainOrUndefined).filter((entry): entry is Annotation => typeof entry?.type === 'string');
};
