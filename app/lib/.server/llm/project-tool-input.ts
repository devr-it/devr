import * as ai from 'ai';
import type { z } from 'zod';
import * as agentLoop from './agent-loop';
import * as projectTools from '~/lib/runtime/projectMcp.shared';

/*
 * Two jobs for malformed build tool calls:
 *
 * 1. repairBuildToolCall fixes a few formatting slips whose meaning is not in
 *    doubt (a line range written as text or as a pair, a stray field from
 *    another tool, plan criteria written as bare sentences). Anything that
 *    would need a guess is left alone, so the model sees the error instead.
 * 2. The hint functions describe what is wrong in fixed wording. They never
 *    echo the model's values or unknown field names, which can carry code or
 *    secrets into an error message.
 */

const {
  project_patch_file: patchTool,
  project_write_file: writeTool,
  project_replace_lines: replaceLinesTool,
} = projectTools.projectToolDefinitions;

type JsonObject = Record<string, unknown>;

/** The parsed value, or undefined when `source` is not JSON. */
function parseJson(source: string): unknown {
  try {
    return JSON.parse(source) as unknown;
  } catch {
    return undefined;
  }
}

function asObject(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : undefined;
}

/** A relaxed `{start: 1, end: 11}` (keys unquoted, either order). */
const LOOSE_RANGE = /^\s*\{\s*(start|end)\s*:\s*(\d+)\s*,\s*(start|end)\s*:\s*(\d+)\s*\}\s*$/;

/**
 * Rewrites the shapes models use for a line range into `{ start, end }`:
 * a JSON string, a loose object literal, or a two-element array. Returns the
 * same value (by identity) when there is nothing it can safely change.
 */
export function coerceLineRange(range: unknown): unknown {
  let candidate = range;

  if (typeof range === 'string') {
    candidate = parseJson(range);

    if (candidate === undefined) {
      const loose = LOOSE_RANGE.exec(range);
      return loose && loose[1] !== loose[3] ? { [loose[1]]: Number(loose[2]), [loose[3]]: Number(loose[4]) } : range;
    }
  }

  if (Array.isArray(candidate) && candidate.length === 2) {
    const [start, end] = candidate;
    return { start, end };
  }

  return candidate;
}

/** The call with `fixed` as its input when that passes `schema`; null otherwise. */
function repaired<Call extends { input: string }>(toolCall: Call, schema: z.ZodType, fixed: unknown): Call | null {
  const check = schema.safeParse(fixed);

  if (!check.success) {
    return null;
  }

  return { ...toolCall, input: JSON.stringify(check.data) };
}

function repairPlan<Call extends { input: string }>(toolCall: Call, args: JsonObject): Call | null {
  const listed = args.criteria;

  const bareSentences =
    Array.isArray(listed) && listed.every((entry) => typeof entry === 'string' && entry.trim() !== '');

  if (!bareSentences) {
    return null;
  }

  const criteria = (listed as string[]).map((description, index) => ({ id: `criterion-${index + 1}`, description }));

  return repaired(toolCall, agentLoop.agentPlanSchema, { ...args, criteria });
}

function repairPatch<Call extends { input: string }>(toolCall: Call, args: JsonObject): Call | null {
  // replacementReason belongs to project_write_file; a text one is dropped, anything else is left for the error.
  const { replacementReason: strayReason, ...rest } = args;
  const hasStrayReason = strayReason !== undefined;

  if (hasStrayReason && typeof strayReason !== 'string') {
    return null;
  }

  const range = coerceLineRange(rest.lineRange);
  const rangeChanged = range !== rest.lineRange;

  if (!rangeChanged && !hasStrayReason) {
    return null;
  }

  return repaired(toolCall, patchTool.inputSchema, rangeChanged ? { ...rest, lineRange: range } : rest);
}

/** Fixes known formatting slips in agent_plan and project_patch_file calls; null when it cannot. */
export const repairBuildToolCall: ai.ToolCallRepairFunction<ai.ToolSet> = async (failed) => {
  const { toolCall } = failed;

  if (!ai.InvalidToolInputError.isInstance(failed.error)) {
    return null;
  }

  const repair =
    toolCall.toolName === 'agent_plan'
      ? repairPlan
      : toolCall.toolName === 'project_patch_file'
        ? repairPatch
        : undefined;

  const args = repair ? asObject(parseJson(toolCall.input)) : undefined;

  return repair && args ? repair(toolCall, args) : null;
};

interface HintRules {
  /** Hint for input that is not a JSON object (or an empty one, when `emptyIsMissing`). */
  missing: string;
  emptyIsMissing: boolean;
  valid: string;

  /** Hint per top-level field that failed. */
  fields: Record<string, string>;

  /** Hint for an issue on any other field. */
  other: string;

  /** Optional override for unknown-key issues. */
  unknownKeys?: (keys: readonly string[], atRoot: boolean) => string;
}

function describeProblems(rawInput: string, schema: z.ZodType, rules: HintRules): string {
  const input = asObject(parseJson(rawInput));

  if (!input || (rules.emptyIsMissing && Object.keys(input).length === 0)) {
    return rules.missing;
  }

  const check = schema.safeParse(input);

  if (check.success) {
    return rules.valid;
  }

  const hints = check.error.issues.map((issue) => {
    if (issue.code === 'unrecognized_keys' && rules.unknownKeys) {
      return rules.unknownKeys(issue.keys, issue.path.length === 0);
    }

    const field = issue.path[0];

    return (typeof field === 'string' && rules.fields[field]) || rules.other;
  });

  return Array.from(new Set(hints)).join(' ');
}

const SUPPLY_PATH = 'Supply the file path as a non-empty string.';
const STRAY_REASON = 'Remove replacementReason. It belongs to project_write_file.';

const PATCH_RULES: HintRules = {
  missing: 'Send one valid JSON object with the patch arguments.',
  emptyIsMissing: false,
  valid: 'Use the declared patch input schema.',
  fields: {
    lineRange: 'Use lineRange as an object with positive integer start and end fields.',
    expectedRevision: 'Copy expectedRevision from the latest numbered read.',
    path: SUPPLY_PATH,
    newText: 'Supply newText as a string with the replacement code.',
    oldText: 'Supply a non-empty oldText string for an exact-match patch.',
    expectedContent: 'Omit expectedContent when patching a numbered range.',
  },
  other:
    'Supply exactly one of lineRange or oldText. For numbered edits, use project_replace_lines with startLine and endLine from the read.',
  unknownKeys: (keys, atRoot) =>
    atRoot && keys.length === 1 && keys[0] === 'replacementReason'
      ? STRAY_REASON
      : 'Remove fields outside the patch schema.',
};

const WRITE_RULES: HintRules = {
  missing:
    'Send one complete JSON object with path and content. If a long source response was cut off, split the implementation into smaller complete files.',
  emptyIsMissing: true,
  valid: 'Use the declared file write input schema.',
  fields: {
    path: SUPPLY_PATH,
    content: 'Supply the complete file contents as a string with real line breaks.',
    overwrite: 'Supply overwrite as a boolean or omit it.',
    replacementReason: 'Omit replacementReason or supply a string of at most 500 characters.',
  },
  other: 'Remove fields outside the file write schema.',
};

const LINE_NUMBERS = 'Supply startLine and endLine as positive JSON integers from the numbered read.';

const REPLACE_LINES_RULES: HintRules = {
  missing:
    'Send one complete JSON object with path, startLine, endLine, expectedRevision, and newText. For a full-file replacement, use project_write_file with complete source.',
  emptyIsMissing: true,
  valid: 'Use the declared numbered edit input schema.',
  fields: {
    path: SUPPLY_PATH,
    startLine: LINE_NUMBERS,
    endLine: LINE_NUMBERS,
    expectedRevision: 'Copy the entire revision from the latest numbered read into expectedRevision.',
    newText: 'Supply newText as a string with the complete replacement lines.',
  },
  other: 'Remove fields outside the numbered edit schema.',
};

/** What to fix in a project_patch_file call, in fixed wording. */
export const getProjectPatchInputHint = (callInput: string) =>
  describeProblems(callInput, patchTool.inputSchema, PATCH_RULES);

/** What to fix in a project_write_file call, in fixed wording. */
export const getProjectWriteInputHint = (callInput: string) =>
  describeProblems(callInput, writeTool.inputSchema, WRITE_RULES);

/** What to fix in a project_replace_lines call, in fixed wording. */
export const getProjectReplaceLinesInputHint = (callInput: string) =>
  describeProblems(callInput, replaceLinesTool.inputSchema, REPLACE_LINES_RULES);
