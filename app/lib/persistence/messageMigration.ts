/**
 * Reading chat messages whatever shape they were saved in.
 *
 * Chats from earlier Devr releases are stored in the "v4" shape: the text in
 * `content`, flags and payloads in `annotations`, tool calls wrapped in
 * `toolInvocation`, attachments as bare base64. Today's code uses the parts
 * shape, `parts: [{ type: 'text' | 'tool-<name>' | 'data-<name>' | ... }]`.
 *
 * Two services live here:
 *   - converting v4 messages to the parts shape as they are loaded, and
 *   - accessors that read either shape, so no caller has to know which one a
 *     given message uses.
 *
 * The types are declared locally on purpose and nothing is imported from
 * `ai`, so SDK upgrades cannot break the reading of old data.
 */

/* ======================================================================== */
/* Shapes                                                                    */
/* ======================================================================== */

/** States a tool part moves through in the parts shape. */
export type ToolState =
  | 'input-streaming'
  | 'input-available'
  | `approval-${'requested' | 'responded'}`
  | `output-${'available' | 'error' | 'denied'}`;

/** v4 tool-call stages, each mapped onto its parts-shape state. */
const V4_STAGE_TO_STATE = Object.freeze({
  ['partial-call' as const]: 'input-streaming' as const,
  ['call' as const]: 'input-available' as const,
  ['result' as const]: 'output-available' as const,
}) satisfies Record<string, ToolState>;

type V4Stage = keyof typeof V4_STAGE_TO_STATE;

interface V4ToolCall {
  toolCallId: string;
  toolName: string;
  args: unknown;
  result?: unknown;
  state: V4Stage;
}

/** v4 attachment: where the file is, its media type, and maybe a file name. */
type V4Attachment = Record<'url' | 'contentType', string> & { name?: string };

/** Fields both message shapes may carry over unchanged. */
type CarriedFields = Partial<{ timestamp: number; name: string; function_call: unknown }>;

/** A message the way earlier releases saved it. */
export type LegacyV4Message = CarriedFields &
  Partial<{
    content: string;
    reasoning: string;
    parts: unknown[];
    annotations: unknown[];
    toolInvocations: V4ToolCall[];
    experimental_attachments: V4Attachment[];
    data: unknown;

    /** Set only when a newer message went through export and import. */
    metadata: Record<string, unknown>;
  }> & { id: string; role: 'data' | 'system' | 'user' | 'assistant' };

interface ToolPartOut {
  type: `tool-${string}`;
  toolCallId: string;
  state?: ToolState;
  input?: unknown;
  output?: unknown;
}

type PartOut =
  | { type: 'text' | 'reasoning'; text: string }
  | { type: 'step-start' }
  | { type: 'file'; url: string; mediaType: string; filename?: string }
  | { type: 'source-url'; url: string; sourceId: string; title?: string }
  | { type: `data-${string}`; data: unknown }
  | ToolPartOut;

/** What migration turns a v4 message into. */
export type MigratedMessage = CarriedFields & {
  id: string;
  role: 'user' | 'assistant' | 'system';
  parts: PartOut[];
  metadata?: Record<string, unknown> & { flags?: string[] };
};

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

const objectOrUndefined = (value: unknown): AnyPart | undefined =>
  typeof value === 'object' && value !== null ? (value as AnyPart) : undefined;

/** Like objectOrUndefined, but arrays do not count. */
const plainOrUndefined = (value: unknown): AnyPart | undefined =>
  Array.isArray(value) ? undefined : objectOrUndefined(value);

const onlyStrings = (list: unknown[]) => list.filter((item): item is string => typeof item === 'string');

const textOf = (part: unknown): string | undefined => {
  const candidate = objectOrUndefined(part);
  return candidate?.type === 'text' && typeof candidate.text === 'string' ? candidate.text : undefined;
};

/** v4 kept bare base64; turn it into a data URL unless it already is one. */
const toDataUrl = (mediaType: string, payload: string) =>
  payload.startsWith('data:') ? payload : `data:${mediaType};base64,${payload}`;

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
/* Recognising v4 messages                                                   */
/* ======================================================================== */

/** True when this one part could only have been written in the v4 shape. */
function partIsV4(part: unknown): boolean {
  const candidate = objectOrUndefined(part);

  if (candidate === undefined) {
    return false;
  }

  const has = (key: string) => key in candidate;

  if (candidate.type === 'tool-invocation' || candidate.type === 'source') {
    return true;
  }

  // Both shapes say type "reasoning"; v4 alone puts the words under `reasoning` rather than `text`.
  if (candidate.type === 'reasoning') {
    return has('reasoning') && !has('text');
  }

  // v4 files: `mimeType` plus bare `data`. Current files: `mediaType` plus `url`.
  if (candidate.type === 'file') {
    return has('mimeType') || has('data');
  }

  return has('args') || has('result') || has('toolInvocation');
}

/** Needs migrating: has no `parts` at all, or at least one part in the v4 shape. */
export const isLegacyV4Message = (message: unknown): message is LegacyV4Message => {
  const parts = objectOrUndefined(message)?.parts;

  if (objectOrUndefined(message) === undefined) {
    return false;
  }

  return parts === undefined || parts === null || (Array.isArray(parts) && parts.some(partIsV4));
};

/* ======================================================================== */
/* Migration                                                                 */
/* ======================================================================== */

function v4CallToPart({ toolName, toolCallId, state, args, result }: V4ToolCall): ToolPartOut {
  const converted: ToolPartOut = { type: `tool-${toolName}`, toolCallId, state: V4_STAGE_TO_STATE[state] };

  if (args !== undefined) {
    converted.input = args;
  }

  if (state === 'result' && result !== undefined) {
    converted.output = result;
  }

  return converted;
}

type PartConverter = (stored: AnyPart) => PartOut | undefined;

const CONVERT_BY_TYPE: Record<string, PartConverter> = {
  text: (stored) => ({ type: 'text', text: stored.text ?? '' }),

  reasoning(stored) {
    const words = stored.text ?? stored.reasoning ?? '';
    return words ? { type: 'reasoning', text: words } : undefined;
  },

  'tool-invocation': (stored) => (stored.toolInvocation ? v4CallToPart(stored.toolInvocation) : undefined),

  source(stored) {
    const { id, url, title } = stored.source ?? {};
    return url ? { type: 'source-url', sourceId: id ?? url, url, title } : undefined;
  },

  file(stored) {
    const mediaType = stored.mediaType ?? stored.mimeType;

    if (!mediaType || !(stored.url || stored.data)) {
      return undefined;
    }

    return { type: 'file', mediaType, filename: stored.filename, url: toDataUrl(mediaType, stored.url ?? stored.data) };
  },

  'step-start': () => ({ type: 'step-start' }),
};

/** One stored part in the parts shape, or undefined when it holds nothing worth keeping. */
function convertPart(stored: unknown): PartOut | undefined {
  const candidate = objectOrUndefined(stored);

  if (candidate === undefined) {
    return undefined;
  }

  const converter = typeof candidate.type === 'string' && Object.hasOwn(CONVERT_BY_TYPE, candidate.type);

  if (converter) {
    return CONVERT_BY_TYPE[candidate.type](candidate);
  }

  // Unknown kinds: keep a flat tool call or loose text when there is one.
  if (typeof candidate.toolName === 'string' && candidate.toolCallId) {
    return {
      type: `tool-${candidate.toolName}`,
      toolCallId: candidate.toolCallId,
      input: candidate.input ?? candidate.args,
      output: candidate.output ?? candidate.result,
      state: candidate.state,
    };
  }

  return typeof candidate.text === 'string' ? { type: 'text', text: candidate.text } : undefined;
}

/**
 * v4 annotations hold two things: plain strings are flags (`hidden`,
 * `no-store`, ...) and go to `metadata.flags`; objects with a `type` become
 * `data-<type>` parts carrying the rest of the object.
 */
function readAnnotations(annotations: unknown[] = []) {
  const flags = onlyStrings(annotations);
  const dataParts: PartOut[] = [];

  for (const entry of annotations) {
    const payload = plainOrUndefined(entry);

    if (payload && typeof payload.type === 'string' && payload.type !== '') {
      const { type, ...rest } = payload;
      dataParts.push({ type: `data-${type}`, data: rest });
    }
  }

  return { flags, dataParts };
}

/** Body parts of a v4 message, before attachments and annotations are added. */
function bodyParts(message: LegacyV4Message): PartOut[] {
  const stored = message.parts ?? [];

  if (stored.length > 0) {
    return stored.flatMap((part) => convertPart(part) ?? []);
  }

  // Oldest records: reasoning and tool calls sat on the message itself.
  const fromFields: PartOut[] = message.reasoning ? [{ type: 'reasoning', text: message.reasoning }] : [];

  return fromFields.concat((message.toolInvocations ?? []).map(v4CallToPart));
}

/** Converts one v4 message to the parts shape. */
export function migrateLegacyMessage(message: LegacyV4Message): MigratedMessage {
  const { flags, dataParts } = readAnnotations(message.annotations);
  const parts = bodyParts(message);
  const { content, role } = message;

  // When text parts exist, `content` is just a copy of them; use it only when there are none.
  if (typeof content === 'string' && content !== '' && !parts.some((part) => part.type === 'text')) {
    parts.push({ type: 'text', text: content });
  }

  const files: PartOut[] = (message.experimental_attachments ?? [])
    .filter((attachment) => Boolean(attachment?.url))
    .map(({ url, name, contentType }) => ({ type: 'file', url, filename: name, mediaType: contentType }));
  const loose: PartOut[] =
    role === 'data' && message.data !== undefined ? [{ type: 'data-message', data: message.data }] : [];

  parts.splice(parts.length, 0, ...files, ...dataParts, ...loose);

  const result: MigratedMessage = { id: message.id, role: role === 'data' ? 'assistant' : role, parts };

  // hidden / no-store are read from metadata.flags, so keep any metadata the message already had.
  if (message.metadata || flags.length) {
    result.metadata = flags.length ? { ...message.metadata, flags } : { ...message.metadata };
  }

  for (const key of ['name', 'function_call', 'timestamp'] as const) {
    if (message[key] !== undefined) {
      Object.assign(result, { [key]: message[key] });
    }
  }

  return result;
}

/** Converts the v4 entries of a stored list and passes the rest through. A non-array gives []. */
export const migrateLegacyMessages = (messages: unknown): MigratedMessage[] =>
  (Array.isArray(messages) ? messages : []).map((entry) =>
    isLegacyV4Message(entry) ? migrateLegacyMessage(entry) : entry,
  );

/* ======================================================================== */
/* Creating messages                                                         */
/* ======================================================================== */

/**
 * A message written in both shapes: `parts` for current readers, plus
 * `content` (and `annotations` for flags) for anything still reading v4.
 * Messages made in memory skip load-time migration, so they must be readable
 * both ways from the moment they exist.
 */
type NewMessage = Pick<MigratedMessage, 'role'> & { text: string; id?: string; flags?: string[] };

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
    return wrapped;
  }

  const kind = candidate?.type;

  // "tool-invocation" is the v4 wrapper, not a tool named "invocation".
  if (typeof kind === 'string' && kind !== 'tool-invocation' && kind.startsWith(TOOL_PREFIX)) {
    return kind.slice(TOOL_PREFIX.length);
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
