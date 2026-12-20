import * as aiSdk from 'ai';
import * as toolInput from '~/lib/.server/llm/orchestration/project-tool-input';
import type { RefusalNotice } from '~/lib/edition';
import { CLOUD_WORDS } from '~/lib/team/cloud-words';
import * as logging from '~/utils/logger';

/*
 * Route failures and the safe wording for AI provider failures.
 *
 * Provider error text may contain request URLs, keys or tool arguments, so it
 * is only inspected to choose a canned message; it is never sent to the
 * browser and never written to the log.
 */

const log = logging.createScopedLogger('api.errors');

/** JSON body of a failed API request; the chat screen picks its alert from these fields. */
export type ApiErrorBody = {
  readonly error: true;
  readonly message: string;
  readonly statusCode: number;

  /** Whether trying the same request again later may work. */
  readonly isRetryable: boolean;
  readonly provider: string;

  /** Stable machine-readable kind, so the browser can tell, say, a missing key from a spent budget. */
  readonly code: string;

  /** A refusal the edition explains itself: the chat shows this title, sentence and next step. */
  readonly notice?: RefusalNotice;
};

interface ApiErrorInit {
  status?: number;
  code?: string;
  isRetryable?: boolean;
  provider?: string;
  cause?: unknown;
  notice?: RefusalNotice;
}

/** A failure that carries its own HTTP status. Anything else a route throws is answered with a 500. */
export class ApiError extends Error {
  override name = 'ApiError';
  declare readonly status: number;
  declare readonly code: string;
  declare readonly isRetryable: boolean;
  declare readonly provider?: string;
  declare readonly notice?: RefusalNotice;

  constructor(message: string, init: ApiErrorInit = {}) {
    super(message, 'cause' in init && init.cause !== undefined ? { cause: init.cause } : undefined);

    const status = init.status ?? 500;
    Object.assign(this, {
      status,
      code: init.code ?? 'internal_error',
      isRetryable: init.isRetryable ?? status >= 500,
      provider: init.provider,
      ...(init.notice ? { notice: init.notice } : {}),
    });
  }

  /** The JSON the browser receives for this failure. */
  get body(): Readonly<ApiErrorBody> {
    const { message, status: statusCode, isRetryable, provider = 'unknown', code, notice } = this;
    return { error: true, message, statusCode, isRetryable, provider, code, ...(notice ? { notice } : {}) };
  }
}

/** 400: the request body failed validation. */
export class ValidationError extends ApiError {
  override name = 'ValidationError';

  /** One line per problem found, for the response and logs. */
  readonly issues: Array<string>;

  constructor(message: string, problems: string[] = []) {
    super(message, { status: 400, isRetryable: false, code: 'invalid_request' });
    this.issues = problems;
  }
}

const KIB = 1024;
const MIB = KIB * KIB;

const readableSize = (bytes: number) =>
  bytes < MIB ? `${Math.round(bytes / KIB)} KB` : `${Math.round(bytes / MIB)} MB`;

/** 413: the body exceeded the route's byte limit. */
export class PayloadTooLargeError extends ApiError {
  override name = 'PayloadTooLargeError';

  constructor(maxBytes: number) {
    const text = `Request body is too large. The limit is ${readableSize(maxBytes)}.`;
    super(text, { status: 413, code: 'payload_too_large', isRetryable: false });
  }
}

/** 408: the body did not arrive in time. */
export class RequestTimeoutError extends ApiError {
  override name = 'RequestTimeoutError';

  constructor(waitedMs: number) {
    const seconds = Math.round(waitedMs / 1000);
    super(`Request body timed out after ${seconds}s.`, { status: 408, code: 'request_timeout', isRetryable: true });
  }
}

const CANCELLED_TEXT = 'Request cancelled.';
const CANCELLED_CODE = 'client_closed_request';

/** 499: the person closed the request, for example by pressing stop. */
export class RequestAbortedError extends ApiError {
  override name = 'RequestAbortedError';

  constructor() {
    super(CANCELLED_TEXT, { status: 499, code: CANCELLED_CODE, isRetryable: false });
  }
}

/**
 * 401 for a missing or refused key. The provider's own text is deliberately dropped.
 * On Devr Cloud the key is the platform's, so the customer reads that the AI is not available (503).
 */
export function toMissingCredentialError(service: string, rawMessage?: string, cloud = false): ApiError {
  if (rawMessage) {
    log.warn('Provider credential error');
  }

  if (cloud) {
    return new ApiError(CLOUD_WORDS.unavailable, { status: 503, isRetryable: true, code: 'ai_unavailable' });
  }

  const init: ApiErrorInit = { status: 401, isRetryable: false, code: 'missing_api_key', provider: service };

  return new ApiError('Invalid or missing API key', init);
}

/* ------------------------------------------------------------------------ */
/* Failures during a model stream                                            */
/* ------------------------------------------------------------------------ */

/** Coarse labels for the log line, tried in order against the lower-cased message. */
const FAILURE_KINDS: ReadonlyArray<{ kind: string; test: RegExp }> = [
  { kind: 'unsupported', test: /unsupported|unrecognized|unknown (?:tool|model)|not supported/ },
  { kind: 'invalid-parameters', test: /parameter|schema|validation|invalid request/ },
  { kind: 'tool-call', test: /tool.call|tool choice|tool input|tool execution|required tool/ },
  { kind: 'timeout-or-abort', test: /timeout|timed out|abort/ },
  { kind: 'authentication', test: /unauthorized|api key|authentication/ },
  { kind: 'billing', test: /credit balance|billing|insufficient_quota|exceeded your current quota|payment required/ },
  { kind: 'rate-limit', test: /rate.limit|too many requests/ },
  { kind: 'tls', test: /certificate|tls|ssl/ },
  { kind: 'network', test: /fetch failed|network|connection|socket/ },
];

function failureKind(message: string | undefined): string | undefined {
  if (message === undefined) {
    return undefined;
  }

  const lower = message.toLowerCase();

  return FAILURE_KINDS.find(({ test }) => test.test(lower))?.kind;
}

function httpStatus(value: unknown): number | undefined {
  const candidate = (value as { statusCode?: unknown } | null | undefined)?.statusCode;
  return Number.isInteger(candidate) ? (candidate as number) : undefined;
}

/** Constructor name for the log, only when it looks like a plain identifier (custom names could carry data). */
function className(value: unknown, otherwise: string): string {
  const name = value instanceof Error ? value.constructor?.name : undefined;
  return typeof name === 'string' && /^[a-zA-Z]\w{0,60}$/.test(name) ? name : otherwise;
}

const SHARED_POOL_SOURCE = 'upstream_provider_shared_pool';

/** OpenRouter answers 429 for a free model whose shared upstream pool is busy; that is not the person's own limit. */
function hitSharedFreePool(error: unknown): boolean {
  const raw = (error as { responseBody?: unknown } | null)?.responseBody;

  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as { error?: { metadata?: { limit_source?: unknown } } } | null;
      return parsed?.error?.metadata?.limit_source === SHARED_POOL_SOURCE;
    } catch {
      return false;
    }
  }

  return false;
}

/** Tools whose bad input gets a specific explanation, with what to call the input and how to fix it. */
const EXPLAINED_TOOL_INPUTS = new Map<string, { label: string; explain?: (input: string) => string }>([
  ['build_plan', { label: 'build plan' }],
  ['workspace_write_file', { label: 'file write', explain: toolInput.getProjectWriteInputHint }],
  ['workspace_patch_file', { label: 'patch', explain: toolInput.getProjectPatchInputHint }],
  ['workspace_replace_lines', { label: 'numbered edit', explain: toolInput.getProjectReplaceLinesInputHint }],
]);

const PLAN_HINT =
  'Invalid build plan arguments. A plan needs goal, steps, requiresPreview and criteria; every criterion needs its own id and a description.';

const GUIDANCE = {
  billing:
    'The AI account has run out of credit, so Devr stopped this build. Your work so far is saved. An admin can add credit with the AI provider, or switch to another key in Settings → Models, then retry.',
  rejectedKey:
    'Invalid or missing API key. The AI provider rejected the key, so Devr couldn’t start this build. The key may have been replaced, revoked or mistyped. An admin can paste a working key in Team → Workspace keys (a key set in the server’s own settings takes priority, so change it there if it is set there), then retry. Your work so far is saved.',
  timeout:
    'The AI provider went quiet in the middle of a step. Everything built before that is saved. Retry to carry on, or pick another model.',
  outputLimit:
    'The model ran out of output room before it finished an action. Retry and ask for a smaller change, or pick a model that can write longer replies.',
  textInsteadOfTool:
    'The model answered with text where the build needed an action, so the build stopped. Retry, or pick a model that is good at using tools.',
  badToolInput: 'The model called a tool with invalid arguments. Retry the call with the input the tool describes.',
  unknownTool: 'The model asked for a tool that does not exist here. Only the tools it was given can be used.',
  unknownModel: 'The AI provider does not know this model. Check its name, or pick another one.',
  missingPrompt:
    'The chosen prompt template did not load. Pick one in Settings → Features → Prompt Library, then retry.',
  badResponse:
    'The AI service sent back something Devr could not read. Its servers may be having trouble, or the model name or key may be wrong. Retry, or pick another model.',
  key: 'Invalid or missing API key. Check the key in Settings → Models.',
  tokens:
    'This chat has grown past what the model can read at once. Start a new chat, or pick a model with a bigger context window.',
  sharedPool:
    'Too many people are using this free model right now. Wait a little and retry, pick another model, or connect your own provider key in OpenRouter to get limits of your own.',
  rateLimit:
    'The AI provider’s rate limit was reached, or there is a problem with the account. Wait a moment and retry; if it keeps happening, check the account with the provider.',
  network: 'Devr could not reach the AI provider. Check the connection and retry.',
  generic: 'The AI provider could not handle this request. Check its settings and retry.',
};

type Guidance = Record<keyof typeof GUIDANCE, string>;

/**
 * The same failures for a Devr Cloud customer, who has no keys, providers or models to check.
 * Text about a bad tool call stays: the model reads it to correct itself.
 */
const CLOUD_GUIDANCE: Guidance = {
  billing: CLOUD_WORDS.unavailable,
  rejectedKey: CLOUD_WORDS.unavailable,
  timeout: CLOUD_WORDS.timeout,
  outputLimit: CLOUD_WORDS.tooBig,
  textInsteadOfTool: CLOUD_WORDS.failed,
  badToolInput: GUIDANCE.badToolInput,
  unknownTool: GUIDANCE.unknownTool,
  unknownModel: CLOUD_WORDS.unavailable,
  missingPrompt: CLOUD_WORDS.failed,
  badResponse: CLOUD_WORDS.unavailable,
  key: CLOUD_WORDS.unavailable,
  tokens: CLOUD_WORDS.tooLong,
  sharedPool: CLOUD_WORDS.busy,
  rateLimit: CLOUD_WORDS.busy,
  network: CLOUD_WORDS.unavailable,
  generic: CLOUD_WORDS.failed,
};

/** The chat screen shows text with this prefix verbatim, knowing it is safe. */
const safeToShow = (guidance: string) => `Custom error: ${guidance}`;

function logFailure(error: unknown, text: string) {
  const inner = error instanceof Error ? error.cause : undefined;
  const kind = failureKind(text) ?? (inner instanceof Error ? failureKind(inner.message) : undefined) ?? 'unclassified';
  const retryFlag = (error as { isRetryable?: unknown } | null)?.isRetryable;

  const fields = [
    `type=${className(error, 'UnknownError')}`,
    `status=${httpStatus(error) ?? 'unknown'}`,
    `retryable=${typeof retryFlag === 'boolean' ? retryFlag : 'unknown'}`,
    `reason=${kind}`,
    `causeType=${className(inner, 'none')}`,
    `causeStatus=${httpStatus(inner) ?? 'unknown'}`,
  ];

  log.error(`Streaming provider error (${fields.join(', ')})`);

  return kind;
}

/** Guidance chosen from the wording of an error nothing more specific matched. */
function guidanceFromWording(
  words: Guidance,
  error: unknown,
  text: string,
  lower: string,
  status: number | undefined,
): string {
  if (text.includes('model') && text.includes('not found')) {
    return words.unknownModel;
  }

  if (lower.includes('prompt not found') || lower.includes('prompt now found')) {
    return words.missingPrompt;
  }

  if (text.includes('Invalid JSON response')) {
    return words.badResponse;
  }

  if (['API key', 'unauthorized', 'authentication'].some((word) => text.includes(word))) {
    return words.key;
  }

  if (text.includes('token') && text.includes('limit')) {
    return words.tokens;
  }

  if (status === 429 || lower.includes('rate limit') || text.includes('429')) {
    return hitSharedFreePool(error) ? words.sharedPool : words.rateLimit;
  }

  if (text.includes('network') || text.includes('timeout')) {
    return words.network;
  }

  return words.generic;
}

/**
 * A message that is safe to show for a failure during a model stream. Only the failure's kind is logged.
 * `cloud`: the reader is a Devr Cloud customer (plain words, nothing about keys or providers).
 */
export function toSafeStreamErrorMessage(failure: unknown, cloud = false): string {
  const words = cloud ? CLOUD_GUIDANCE : GUIDANCE;
  const show = cloud ? (guidance: string) => guidance : safeToShow;

  const explained = aiSdk.InvalidToolInputError.isInstance(failure)
    ? EXPLAINED_TOOL_INPUTS.get(failure.toolName)
    : undefined;

  if (explained && aiSdk.InvalidToolInputError.isInstance(failure)) {
    if (!explained.explain) {
      log.warn(`Invalid ${explained.label} arguments`);
      return PLAN_HINT;
    }

    const message = `Invalid ${explained.label} arguments. ${explained.explain(failure.toolInput)}`;
    log.warn(message);

    return message;
  }

  const text = failure instanceof Error ? failure.message : String(failure);
  const lower = text.toLowerCase();
  const status = httpStatus(failure);
  const kind = logFailure(failure, text);

  if (kind === 'billing' || status === 402) {
    return show(words.billing);
  }

  if (status === 401 || status === 403 || /invalid x-api-key|incorrect api key|invalid api key/.test(lower)) {
    return show(words.rejectedKey);
  }

  const timeoutName = failure instanceof Error && failure.name === 'TimeoutError';

  if (timeoutName || /timeout|timed\s*out/.test(lower)) {
    return show(words.timeout);
  }

  if (aiSdk.ToolChoiceViolationError.isInstance(failure)) {
    return show(failure.finishReason === 'length' ? words.outputLimit : words.textInsteadOfTool);
  }

  if (aiSdk.InvalidToolInputError.isInstance(failure) || lower.startsWith('invalid input for tool ')) {
    return show(words.badToolInput);
  }

  if (aiSdk.NoSuchToolError.isInstance(failure) || lower.startsWith('model tried to call unavailable tool ')) {
    return show(words.unknownTool);
  }

  return show(guidanceFromWording(words, failure, text, lower, status));
}

/* ------------------------------------------------------------------------ */
/* Route responses                                                           */
/* ------------------------------------------------------------------------ */

/** True for a cancelled request: our own RequestAbortedError, or anything named AbortError. */
export function isAbortError(failure: unknown): boolean {
  return failure instanceof ApiError
    ? failure.code === CANCELLED_CODE
    : (failure as { name?: unknown } | null | undefined)?.name === 'AbortError';
}

const respond = (body: ApiErrorBody) =>
  Response.json(body, { status: body.statusCode, headers: { 'Content-Type': 'application/json' } });

/** Response for a caught error: an ApiError speaks for itself, a cancel is 499, anything else a generic 500. */
export function toApiErrorResponse(failure: unknown, otherwiseProvider = 'unknown'): Response {
  if (failure instanceof ApiError) {
    return respond({ ...failure.body, provider: failure.provider ?? otherwiseProvider });
  }

  const cancelled = isAbortError(failure);

  if (!cancelled) {
    log.error('Unhandled route error');
  }

  return respond({
    error: true,
    message: cancelled ? CANCELLED_TEXT : 'An unexpected error occurred',
    statusCode: cancelled ? 499 : 500,
    isRetryable: !cancelled,
    provider: otherwiseProvider,
    code: cancelled ? 'cancelled' : 'internal_error',
  });
}
