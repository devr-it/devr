import {
  type AnyPart,
  type ToolState,
  type V4Stage,
  V4_STAGE_TO_STATE,
  objectOrUndefined,
  onlyStrings,
  plainOrUndefined,
  toDataUrl,
} from '~/lib/common/messages/parts';
import { upgradeToolHistory } from '~/lib/common/messages/tool-history';

/** Conversion is confined to imports and storage. Live messages are read through the shared conversation API. */
type V4ToolCall = Record<'toolName' | 'toolCallId', string> & { state: V4Stage; args: unknown; result?: unknown };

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

  for (const attachment of message.experimental_attachments ?? []) {
    if (attachment?.url) {
      parts.push({ type: 'file', url: attachment.url, filename: attachment.name, mediaType: attachment.contentType });
    }
  }

  for (const data of dataParts) {
    parts.push(data);
  }

  if (role === 'data' && message.data !== undefined) {
    parts.push({ type: 'data-message', data: message.data });
  }

  const result: MigratedMessage = { id: message.id, role: role === 'data' ? 'assistant' : role, parts };

  // hidden / no-store are read from metadata.flags, so keep any metadata the message already had.
  if (message.metadata || flags.length) {
    result.metadata = { ...message.metadata };

    if (flags.length) {
      const previous = message.metadata?.flags;
      result.metadata.flags = [...new Set([...(Array.isArray(previous) ? onlyStrings(previous) : []), ...flags])];
    }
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
    upgradeToolHistory(isLegacyV4Message(entry) ? migrateLegacyMessage(entry) : entry),
  );
