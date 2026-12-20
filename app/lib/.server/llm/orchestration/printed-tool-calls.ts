/*
 * Some models answer a "you must call a tool" step by writing the call out as
 * JSON instead of using the tools interface. When the whole reply is exactly
 * such a call (or a short list of them) to a tool that is really on offer,
 * it can be turned back into a native call. Anything looser, such as words
 * around the JSON, an unknown tool or extra fields, is rejected so a tool never
 * runs because of incidental text.
 */

export interface PrintedToolCall {
  name: string;
  input: Record<string, unknown>;
}

/** Calls accepted from one reply. More than this is not a believable single step. */
export const MAX_PRINTED_CALLS = 8;

/** Nested single-item lists ([[{…}]]) are unwrapped this many levels at most. */
const MAX_LIST_NESTING = 3;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The reply without a surrounding ``` or ```json fence. */
function unfence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);

  return fenced ? fenced[1] : trimmed;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function toCall(entry: unknown, available: ReadonlySet<string>): PrintedToolCall | null {
  if (!isRecord(entry)) {
    return null;
  }

  const { name, parameters } = entry;
  const onlyKnownKeys = Object.keys(entry).every((key) => key === 'name' || key === 'parameters');

  if (!onlyKnownKeys || typeof name !== 'string' || !available.has(name) || !isRecord(parameters)) {
    return null;
  }

  return { name, input: parameters };
}

/**
 * The tool calls a reply printed, or an empty list when the reply is not
 * exactly a valid call. With `requiredTool`, at least one call must be to it.
 */
export function parsePrintedToolCalls(
  text: string,
  availableTools: Iterable<string>,
  requiredTool?: string,
): PrintedToolCall[] {
  let value = parseJson(unfence(text));

  for (let level = 0; level < MAX_LIST_NESTING && Array.isArray(value) && value.length === 1; level++) {
    if (!Array.isArray(value[0])) {
      break;
    }

    value = value[0];
  }

  const entries = Array.isArray(value) ? value : [value];

  if (entries.length === 0 || entries.length > MAX_PRINTED_CALLS) {
    return [];
  }

  const available = new Set(availableTools);
  const calls: PrintedToolCall[] = [];

  for (const entry of entries) {
    const call = toCall(entry, available);

    if (!call) {
      return [];
    }

    calls.push(call);
  }

  if (requiredTool !== undefined && !calls.some((call) => call.name === requiredTool)) {
    return [];
  }

  return calls;
}
