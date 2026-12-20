import { z } from 'zod';
import * as apiErrors from './errors';
import type * as modelStream from '~/lib/.server/llm/orchestration/stream-text';
import type * as llmConstants from '~/lib/common/file-tree';
import type * as designTypes from '~/types/design-scheme';
import type * as modelTypes from '~/types/model';

/*
 * Request-body contracts for the model routes.
 *
 * Every number below caps what one HTTP request can make the server do: how
 * much it reads, how much it hands to a provider, and how many provider
 * round-trips it may trigger. The shapes stay permissive about unknown keys
 * (the AI SDK grows new part types) but strict about size.
 */

const KIB = 1024;
const MIB = KIB * KIB;

/** Pictures and files one message may carry. */
const PER_MESSAGE_ATTACHMENTS = 20;

export const REQUEST_LIMITS = Object.freeze({
  /** The chat body carries the project's files, so its ceiling is large. */
  MAX_CHAT_BODY_BYTES: 16 * MIB,

  /** A pasted image travels inline as a data URL and may use most of the chat budget. */
  MAX_ATTACHMENT_URL_CHARS: 16 * MIB,
  MAX_LLMCALL_BODY_BYTES: MIB,
  MAX_MESSAGES: 500,
  MAX_PARTS_PER_MESSAGE: 1_000,

  /** One text part: room for a big pasted file, not for a runaway. */
  MAX_TEXT_PART_CHARS: 1e6,
  MAX_ATTACHMENTS_PER_MESSAGE: PER_MESSAGE_ATTACHMENTS,
  MAX_URL_CHARS: 8 * KIB,
  MAX_ID_CHARS: 256,
  MAX_PROMPT_ID_CHARS: KIB / 8,
  MAX_PATH_CHARS: KIB,
  MAX_FILES: 5000,
  MAX_FILE_CONTENT_CHARS: 4 * MIB,

  /**
   * Model round-trips per request. Each step is a paid provider call, so a
   * client-chosen value is capped well above any real setting (the UI uses 5).
   */
  MAX_LLM_STEPS: 50,
});

const L = REQUEST_LIMITS;

const ROLES = ['system', 'user', 'assistant'] as const;
const ENTRY_KINDS = ['file', 'folder'] as const;

/** Small reusable field builders: every string is bounded, every flag optional. */
const capped = (max: number) => z.string().max(max);

const maybe = {
  text: (max: number) => capped(max).optional(),
  flag: () => z.boolean().optional(),
};

/** The longest URL a part may carry: inline data URLs get the attachment budget. */
const urlCeiling = (url: string) => (url.startsWith('data:') ? L.MAX_ATTACHMENT_URL_CHARS : L.MAX_URL_CHARS);

/** Adds a custom issue; keeps the refinements below one line each. */
function flag(ctx: z.RefinementCtx, text: string, path?: string[]) {
  ctx.addIssue(path ? { code: 'custom', message: text, path } : { code: 'custom', message: text });
}

/*
 * One part of a UI message. Unknown part types and extra fields pass through,
 * because a new SDK release must not start rejecting real conversations; the
 * text size and URL size are what is checked.
 */
const messagePart = z
  .looseObject({
    type: capped(128),
    text: maybe.text(L.MAX_TEXT_PART_CHARS),
    url: z.optional(z.string()),
    mediaType: maybe.text(255),
    filename: maybe.text(L.MAX_PATH_CHARS),
    mimeType: maybe.text(255),
  })
  .superRefine((part, ctx) => {
    const hasUrl = typeof part.url === 'string';

    if (part.type === 'file' && !hasUrl) {
      flag(ctx, 'file parts must carry a url', ['url']);
    }

    if (hasUrl && part.url!.length > urlCeiling(part.url!)) {
      flag(ctx, 'url is too long', ['url']);
    }
  });

/** Files attached to a message, counting both current file parts and v4 attachments. */
function attachmentCount(entry: { parts?: Array<{ type: string }>; experimental_attachments?: unknown[] }): number {
  let count = entry.experimental_attachments?.length ?? 0;

  for (const part of entry.parts ?? []) {
    if (part.type === 'file') {
      count += 1;
    }
  }

  return count;
}

/*
 * A UI message. Messages saved by the older v4 format carry `content` instead
 * of `parts`; they are still accepted so an old conversation can be resumed.
 */
const chatMessage = z
  .looseObject({
    id: maybe.text(L.MAX_ID_CHARS),
    role: z.enum(ROLES),
    parts: z.array(messagePart).max(L.MAX_PARTS_PER_MESSAGE).optional(),
    content: z.string().or(z.array(z.unknown())).optional(),
    experimental_attachments: z.array(z.unknown()).max(L.MAX_ATTACHMENTS_PER_MESSAGE).optional(),
  })
  .superRefine((entry, ctx) => {
    if (attachmentCount(entry) > L.MAX_ATTACHMENTS_PER_MESSAGE) {
      flag(ctx, `at most ${L.MAX_ATTACHMENTS_PER_MESSAGE} attachments per message`);
    }

    if (isLegacyMessage(entry) || Array.isArray(entry.parts)) {
      return;
    }

    flag(ctx, 'message must include parts or legacy content');
  });

const projectEntry = z
  .looseObject({
    type: z.enum(ENTRY_KINDS),
    content: maybe.text(L.MAX_FILE_CONTENT_CHARS),
    isBinary: maybe.flag(),
    isLocked: maybe.flag(),
    lockedByFolder: maybe.text(L.MAX_PATH_CHARS),
  })
  .superRefine((entry, ctx) => {
    if (entry.type === 'file' && typeof entry.content !== 'string') {
      flag(ctx, 'file entries must carry content', ['content']);
    }
  });

const projectFiles = z.record(capped(L.MAX_PATH_CHARS), projectEntry).superRefine((files, ctx) => {
  if (Object.keys(files).length > L.MAX_FILES) {
    flag(ctx, `at most ${L.MAX_FILES} files`);
  }
});

const shortLabels = z.array(capped(64)).max(64);

const designSchemeShape = z.looseObject({
  palette: z.record(capped(64), capped(64)),
  features: shortLabels,
  font: shortLabels,
});

const STACKS = ['auto', 'react', 'node-api', 'nextjs', 'fastapi'] as const;
const CHAT_MODES = ['discuss', 'build'] as const;

/*
 * POST /api/chat.
 *
 * Provider credentials live in a cookie. A client that still puts `apiKeys`
 * in the body has them stripped here, at the edge, so no code after parsing
 * (a log line included) can ever see them.
 */
const chatBody = z.looseObject({
  messages: z.array(chatMessage).min(1, 'at least one message is required').max(L.MAX_MESSAGES),
  files: projectFiles.optional(),
  promptId: maybe.text(L.MAX_PROMPT_ID_CHARS),
  contextOptimization: maybe.flag(),
  chatMode: z.enum(CHAT_MODES).optional(),
  agentMode: maybe.flag(),
  timeZone: maybe.text(64),
  designScheme: designSchemeShape.optional(),
  library: z
    .object({
      designId: capped(64).nullable().optional(),
      skillIds: z.array(capped(64)).max(60).optional(),
    })
    .optional(),
  brief: z.object({ stack: z.enum(STACKS).optional(), mvp: maybe.flag() }).optional(),
  voice: maybe.flag(),

  /** Settings > "Faster builds": the provider's fast mode where offered (costs more). */
  fasterBuilds: maybe.flag(),

  /** Owning project, used for usage records only; never shown to the model. */
  projectId: maybe.text(L.MAX_ID_CHARS),

  /** Present when Devr itself sent the request to repair an error; counts tries from 1. */
  autoFixAttempt: z.number().int().min(1).max(10).optional(),
  maxLLMSteps: z.number().int().min(1).max(L.MAX_LLM_STEPS).optional(),
  webSearchEnabled: maybe.flag(),
  connectorEnabled: z.object({ browserUseCloud: maybe.flag() }).optional(),
  toolEnabled: z.record(capped(256), z.boolean()).optional(),
});

export const chatRequestSchema = chatBody.transform(({ apiKeys: _dropped, ...rest }) => rest);

export type ChatRequest = z.output<typeof chatRequestSchema>;

/** POST /api/enhancer. */
const enhancerFields = {
  message: capped(L.MAX_TEXT_PART_CHARS).min(1),
  model: capped(256).min(1),
  provider: z.looseObject({ name: z.string().min(1).max(128) }),

  /** The open project, for labelling usage; ignored unless the person can open it. */
  projectId: maybe.text(L.MAX_ID_CHARS),
};

export const enhancerRequestSchema = z.looseObject(enhancerFields);

export type EnhancerRequest = z.output<typeof enhancerRequestSchema>;

/** How many issues a 400 reports; a nested failure can produce dozens. */
const REPORTED_ISSUES = 5;

/** Validates `body` with `schema`; a failure becomes a ValidationError listing the first few issues. */
export function parseBody<Shape extends z.ZodType>(schema: Shape, input: unknown, label: string): z.output<Shape> {
  const checked = schema.safeParse(input);

  if (!checked.success) {
    const details = checked.error.issues
      .slice(0, REPORTED_ISSUES)
      .map((issue) => `${issue.path.length ? issue.path.join('.') : '(root)'}: ${issue.message}`);

    throw new apiErrors.ValidationError(`Invalid ${label} request.`, details);
  }

  return checked.data;
}

/*
 * The casts below are the single place where a validated body is handed back
 * as the SDK's or app's own types. The schema has already proven the shape is
 * bounded; these only restore the static type.
 */
const restore = <T>(validated: unknown) => validated as T;

export const asMessages = (validated: ChatRequest['messages']) => restore<modelStream.Messages>(validated);

export const asFileMap = (validated: ChatRequest['files']) => restore<llmConstants.FileMap | undefined>(validated);

export const asDesignScheme = (validated: ChatRequest['designScheme']) =>
  restore<designTypes.DesignScheme | undefined>(validated);

export const asProviderInfo = (validated: EnhancerRequest['provider']) => restore<modelTypes.ProviderInfo>(validated);

/** A message saved in the older v4 format: no `parts` array, but a `content` field. */
export function isLegacyMessage(entry: { parts?: unknown; content?: unknown }): boolean {
  return !Array.isArray(entry.parts) && entry.content !== undefined;
}
