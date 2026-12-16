import * as aiSdk from 'ai';
import * as toolInput from '~/lib/.server/llm/project-tool-input';
import type { RefusalNotice } from '~/lib/edition';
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

/** 401 for a missing or refused key. The provider's own text is deliberately dropped. */
export function toMissingCredentialError(service: string, rawMessage?: string): ApiError {
  if (rawMessage) {
    log.warn('Provider credential error');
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
  ['agent_plan', { label: 'build plan' }],
  ['project_write_file', { label: 'file write', explain: toolInput.getProjectWriteInputHint }],
  ['project_patch_file', { label: 'patch', explain: toolInput.getProjectPatchInputHint }],
  ['project_replace_lines', { label: 'numbered edit', explain: toolInput.getProjectReplaceLinesInputHint }],
]);

const PLAN_HINT =
  'Invalid build plan arguments. Include a goal, steps, requiresPreview, and criteria with a unique id and a description for each criterion.';

const GUIDANCE = {
  billing:
    'The AI account has run out of credit, so Devr stopped this build. Your work so far is saved. An admin can add credit with the AI provider, or switch to another key in Settings → Models, then retry.',
  rejectedKey:
    'Invalid or missing API key. The AI provider rejected the key, so Devr couldn’t start this build. The key may have been replaced, revoked or mistyped. An admin can paste a working key in Team → Workspace keys (a key set in the server’s own settings takes priority, so change it there if it is set there), then retry. Your work so far is saved.',
  timeout:
    'The AI provider stopped responding before the next step completed. Completed file changes and tool results are preserved. Retry to continue, or select a different model.',
  outputLimit:
    'The model reached its output limit before completing a required tool call. Retry with a smaller edit or select a model with a larger output budget.',
  textInsteadOfTool:
    'The selected model returned text instead of the required tool call, so the build could not continue. Retry or select a model that reliably supports tool calling.',
  badToolInput: 'The model supplied invalid tool arguments. Retry the tool call using its declared input schema.',
  unknownTool: 'The model requested an unavailable tool. Use one of the supplied tools instead.',
  unknownModel: 'Invalid model selected. Please check that the model name is correct and available.',
  missingPrompt:
    'The selected prompt template could not be loaded. Check Settings → Features → Prompt Library, then retry.',
  badResponse:
    'The AI service returned an invalid response. This may be due to an invalid model name, API rate limiting, or server issues. Try selecting a different model or check your API key.',
  key: 'Invalid or missing API key. Please check your API key configuration.',
  tokens:
    'Token limit exceeded. The conversation is too long for the selected model. Try using a model with larger context window or start a new conversation.',
  sharedPool:
    'The selected free model is rate-limited by its upstream provider pool. Retry shortly, add your own OpenRouter provider key to use your own limits, or choose another model.',
  rateLimit:
    'API rate limit exceeded, or the provider rejected the request for account reasons. Check your provider account and try again.',
  network: 'Network error. Please check your internet connection and try again.',
  generic: 'The AI provider request failed. Check your provider settings and try again.',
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
function guidanceFromWording(error: unknown, text: string, lower: string, status: number | undefined): string {
  if (text.includes('model') && text.includes('not found')) {
    return GUIDANCE.unknownModel;
  }

  if (lower.includes('prompt not found') || lower.includes('prompt now found')) {
    return GUIDANCE.missingPrompt;
  }

  if (text.includes('Invalid JSON response')) {
    return GUIDANCE.badResponse;
  }

  if (['API key', 'unauthorized', 'authentication'].some((word) => text.includes(word))) {
    return GUIDANCE.key;
  }

  if (text.includes('token') && text.includes('limit')) {
    return GUIDANCE.tokens;
  }

  if (status === 429 || lower.includes('rate limit') || text.includes('429')) {
    return hitSharedFreePool(error) ? GUIDANCE.sharedPool : GUIDANCE.rateLimit;
  }

  if (text.includes('network') || text.includes('timeout')) {
    return GUIDANCE.network;
  }

  return GUIDANCE.generic;
}

/** A message that is safe to show for a failure during a model stream. Only the failure's kind is logged. */
export function toSafeStreamErrorMessage(failure: unknown): string {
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
    return safeToShow(GUIDANCE.billing);
  }

  if (status === 401 || status === 403 || /invalid x-api-key|incorrect api key|invalid api key/.test(lower)) {
    return safeToShow(GUIDANCE.rejectedKey);
  }

  const timeoutName = failure instanceof Error && failure.name === 'TimeoutError';

  if (timeoutName || /timeout|timed\s*out/.test(lower)) {
    return safeToShow(GUIDANCE.timeout);
  }

  if (aiSdk.ToolChoiceViolationError.isInstance(failure)) {
    return safeToShow(failure.finishReason === 'length' ? GUIDANCE.outputLimit : GUIDANCE.textInsteadOfTool);
  }

  if (aiSdk.InvalidToolInputError.isInstance(failure) || lower.startsWith('invalid input for tool ')) {
    return safeToShow(GUIDANCE.badToolInput);
  }

  if (aiSdk.NoSuchToolError.isInstance(failure) || lower.startsWith('model tried to call unavailable tool ')) {
    return safeToShow(GUIDANCE.unknownTool);
  }

  return safeToShow(guidanceFromWording(failure, text, lower, status));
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
