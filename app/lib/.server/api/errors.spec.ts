import * as aiSdk from 'ai';
import * as fc from 'fast-check';
import { vi, it, expect, describe, beforeEach, afterEach, type MockInstance } from 'vitest';
import * as errs from './errors';
import { mentionsSetup } from '~/lib/team/cloud-words';

const SECRET = 'sk-canary-5b02e7';
const FALLBACK_TEXT = 'Custom error: The AI provider could not handle this request. Check its settings and retry.';

const safeMessage = (failure: unknown) => errs.toSafeStreamErrorMessage(failure);

let consoleSpy: MockInstance;

beforeEach(() => {
  consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  consoleSpy.mockRestore();
});

const loggedText = () => consoleSpy.mock.calls.flat().map(String).join('\n');

function failing(text: string, statusCode: number, more: Record<string, unknown> = {}) {
  const failure = new Error(text) as Error & Record<string, unknown>;
  failure.statusCode = statusCode;

  return Object.assign(failure, more);
}

function invalidInputFor(toolName: string, toolInput: string) {
  return new aiSdk.InvalidToolInputError({ toolName, toolInput, cause: new Error('zod rejected it') });
}

const shaped = (statusCode: number, message: string, code: string, isRetryable: boolean, provider: string) =>
  ({ error: true, statusCode, message, code, isRetryable, provider }) satisfies errs.ApiErrorBody;

async function decode(res: Response) {
  return {
    status: res.status,
    type: res.headers.get('content-type') ?? '',
    json: (await res.json()) as Record<string, unknown>,
  };
}

describe('ApiError and its subclasses', () => {
  it('is a retryable 500 internal_error out of the box', () => {
    const plain = new errs.ApiError('kaboom');

    expect(plain instanceof Error).toBe(true);
    expect([plain.name, plain.status, plain.code, plain.isRetryable]).toEqual([
      'ApiError',
      500,
      'internal_error',
      true,
    ]);
    expect(plain.body).toEqual(shaped(500, 'kaboom', 'internal_error', true, 'unknown'));
  });

  it('infers retryability from the status but lets the caller override it', () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 599 }), fc.option(fc.boolean(), { nil: undefined }), (status, flag) => {
        const built = new errs.ApiError('m', { status, isRetryable: flag });
        expect(built.isRetryable).toBe(flag ?? status >= 500);
        expect(built.body.statusCode).toBe(status);
      }),
    );
  });

  it('records a cause only when one is passed', () => {
    const origin = new TypeError('origin');

    expect(new errs.ApiError('outer', { cause: origin }).cause).toBe(origin);
    expect(Object.prototype.hasOwnProperty.call(new errs.ApiError('alone'), 'cause')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(new errs.ApiError('alone', { cause: undefined }), 'cause')).toBe(false);
  });

  it('makes ValidationError a non-retryable 400 with its list of issues', () => {
    const invalid = new errs.ValidationError('rejected body', ['name missing', 'age negative']);

    expect([invalid.name, invalid.status, invalid.code, invalid.isRetryable]).toEqual([
      'ValidationError',
      400,
      'invalid_request',
      false,
    ]);
    expect(invalid.issues).toEqual(['name missing', 'age negative']);
    expect(new errs.ValidationError('no details').issues).toHaveLength(0);
  });

  it('makes PayloadTooLargeError a 413 that states the limit in KB or MB', () => {
    const big = new errs.PayloadTooLargeError(5 * 1024 * 1024);

    expect([big.status, big.code, big.isRetryable]).toEqual([413, 'payload_too_large', false]);
    expect(big.message).toMatch(/5 MB\.$/);
    expect(new errs.PayloadTooLargeError(256 * 1024).message).toMatch(/256 KB\.$/);
  });

  it('makes RequestTimeoutError a retryable 408 counted in seconds', () => {
    const late = new errs.RequestTimeoutError(12_400);

    expect([late.status, late.code, late.isRetryable]).toEqual([408, 'request_timeout', true]);
    expect(late.message).toContain('12s');
  });

  it('makes RequestAbortedError a final 499', () => {
    const stopped = new errs.RequestAbortedError();

    expect([stopped.status, stopped.code, stopped.isRetryable]).toEqual([499, 'client_closed_request', false]);
    expect(stopped.message).toBe('Request cancelled.');
  });
});

describe('missing credential errors', () => {
  it('answers 401 without repeating anything the provider said', async () => {
    const providerSaid = `POST https://llm.invalid/v2?api_key=${SECRET} -> denied`;
    const { status, json } = await decode(errs.toApiErrorResponse(errs.toMissingCredentialError('Zed', providerSaid)));

    expect(status).toBe(401);
    expect(json).toEqual(shaped(401, 'Invalid or missing API key', 'missing_api_key', false, 'Zed'));
    expect(JSON.stringify(json) + loggedText()).not.toContain(SECRET);
  });
});

describe('isAbortError', () => {
  it('recognises our cancel error and anything named AbortError', () => {
    const candidates = [new errs.RequestAbortedError(), new DOMException('halt', 'AbortError'), { name: 'AbortError' }];
    expect(candidates.map(errs.isAbortError)).toEqual([true, true, true]);
  });

  it('rejects other ApiErrors, look-alike messages and empty values', () => {
    const notCancels = [
      new errs.ApiError('x', { status: 499 }),
      new Error('AbortError'),
      null,
      undefined,
      'AbortError',
    ];
    expect(notCancels.map(errs.isAbortError)).toEqual([false, false, false, false, false]);
  });
});

describe('toApiErrorResponse', () => {
  it('prefers the provider on the error over the fallback', async () => {
    const tagged = await decode(
      errs.toApiErrorResponse(new errs.ApiError('t', { status: 409, provider: 'Own' }), 'Fb'),
    );

    const untagged = await decode(errs.toApiErrorResponse(new errs.ApiError('t', { status: 409 }), 'Fb'));

    expect([tagged.status, tagged.json.provider]).toEqual([409, 'Own']);
    expect([untagged.status, untagged.json.provider]).toEqual([409, 'Fb']);
  });

  it('passes a ValidationError through as a 400 body', async () => {
    const { status, json } = await decode(errs.toApiErrorResponse(new errs.ValidationError('bad shape')));

    expect(status).toBe(400);
    expect(json).toEqual(shaped(400, 'bad shape', 'invalid_request', false, 'unknown'));
  });

  it('turns an abort into a non-retryable 499 cancelled body', async () => {
    const { status, json } = await decode(errs.toApiErrorResponse({ name: 'AbortError' }, 'Q'));

    expect(status).toBe(499);
    expect(json).toEqual(shaped(499, 'Request cancelled.', 'cancelled', false, 'Q'));
  });

  it('masks every other thrown value as a retryable 500', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string(), async (noise) => {
        const { status, type, json } = await decode(errs.toApiErrorResponse(new Error(noise + SECRET)));

        expect(status).toBe(500);
        expect(type).toMatch(/application\/json/);
        expect(json).toEqual(shaped(500, 'An unexpected error occurred', 'internal_error', true, 'unknown'));
      }),
      { numRuns: 25 },
    );
  });
});

describe('safe stream error messages', () => {
  it('logs only a classification of the error and its cause', () => {
    const inner = new aiSdk.APICallError({
      message: `TLS handshake failed for ${SECRET}`,
      url: 'https://llm.invalid/chat',
      requestBodyValues: { secret: SECRET },
      statusCode: 502,
    });

    const outer = new Error(`stream broke ${SECRET}`, { cause: inner });
    outer.name = `Custom${SECRET}`;

    safeMessage(outer);

    const log = loggedText();

    for (const piece of ['type=Error', 'reason=tls', 'causeType=APICallError', 'causeStatus=502']) {
      expect(log).toContain(piece);
    }

    expect(log).not.toContain(SECRET);
  });

  it('falls back to generic guidance for unrecognised wording', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z]{1,10}$/), (word) => {
        expect(safeMessage(new Error(`qq ${word} ${SECRET}`))).not.toContain(SECRET);
      }),
      { numRuns: 40 },
    );
    expect(safeMessage(new Error(`GET https://llm.invalid/?token=${SECRET} exploded`))).toBe(FALLBACK_TEXT);
  });

  const guidanceTable: Array<[string, unknown, string]> = [
    ['quota wording', new Error('You exceeded your current quota'), 'run out of credit'],
    ['a 402 status', failing('declined', 402), 'run out of credit'],
    ['a 401 status', failing('denied', 401), 'rejected the key'],
    ['a 403 status', failing('denied', 403), 'rejected the key'],
    ['incorrect api key text', new Error('Incorrect API key provided'), 'rejected the key'],
    ['timeout text', new Error('socket Timeout while waiting'), 'went quiet'],
    ['missing model', new Error('the model zz-9 was not found'), 'does not know this model'],
    ['missing prompt', new Error('prompt not found for id 7'), 'Prompt Library'],
    ['unparseable payload', new Error('Invalid JSON response at byte 3'), 'could not read'],
    ['key wording', new Error(`unauthorized use of ${SECRET}`), 'Check the key in Settings'],
    ['context overflow', new Error('maximum token limit reached'), 'past what the model can read'],
    ['rate wording', new Error('hit rate limit for org'), 'rate limit was reached'],
    ['bare 429', failing(`refused ${SECRET}`, 429), 'rate limit was reached'],
    ['network wording', new Error('network down'), 'could not reach the AI provider'],
    ['a plain string', 'weird value', 'could not handle this request'],
  ];

  it.each(guidanceTable)('gives safe guidance for %s', (_name, failure, fragment) => {
    const text = safeMessage(failure);

    expect(text.slice(0, 14)).toBe('Custom error: ');
    expect(text).toContain(fragment);
    expect(text).not.toContain(SECRET);
  });

  it('reads a TimeoutError DOMException as a stalled step, not a connectivity problem', () => {
    const text = safeMessage(new DOMException('no chunk for 30000ms', 'TimeoutError'));

    expect(text).toContain('went quiet');
    expect(text).toContain('built before that is saved');
    expect(text).not.toContain('connection');
  });

  it('separates a busy shared free pool from the caller’s own rate limit', () => {
    const body = {
      error: { message: 'Upstream said hold on', metadata: { limit_source: 'upstream_provider_shared_pool' } },
    };

    const pool = failing('free tier throttled', 429, { responseBody: JSON.stringify({ ...body, ref: SECRET }) });
    const own = failing('throttled', 429, { responseBody: '{broken' });
    const otherSource = failing('throttled', 429, { responseBody: '{"error":{"metadata":{"limit_source":"key"}}}' });

    const poolText = safeMessage(pool);

    expect(poolText).toMatch(/free model right now/);
    expect(poolText).toMatch(/provider key in OpenRouter/);
    expect(poolText).not.toContain(SECRET);
    expect(poolText).not.toContain('hold on');
    expect(safeMessage(own)).toContain('rate limit was reached');
    expect(safeMessage(otherSource)).toContain('rate limit was reached');
  });

  it('distinguishes a truncated required tool call from a text reply', () => {
    const violation = (finishReason: 'length' | 'stop') =>
      new aiSdk.ToolChoiceViolationError({
        finishReason,
        toolChoice: { type: 'required' as const },
        provider: 'test.vendor',
        modelId: 'mx',
        content: [{ type: 'text', text: SECRET }],
      });

    const cut = safeMessage(violation('length'));

    expect(cut).toContain('ran out of output room');
    expect(cut).not.toContain(SECRET);
    expect(safeMessage(violation('stop'))).toContain('answered with text');
  });

  it('keeps tool names and inputs out of generic tool guidance', () => {
    const badInput = invalidInputFor('workspace_read_file', SECRET);
    const noTool = new aiSdk.NoSuchToolError({ toolName: SECRET });

    for (const failure of [badInput, badInput.message]) {
      const text = safeMessage(failure);
      expect(text).toContain('tool with invalid arguments');
      expect(text).not.toContain(SECRET);
    }

    for (const failure of [noTool, noTool.message]) {
      const text = safeMessage(failure);
      expect(text).toContain('does not exist here');
      expect(text).not.toContain(SECRET);
    }
  });

  it('answers malformed build_plan input with the plan hint', () => {
    const text = safeMessage(invalidInputFor('build_plan', `{"goal":"${SECRET}"}`));

    expect(text.startsWith('Invalid build plan arguments.')).toBe(true);
    expect(text).toContain('requiresPreview');
    expect(text).not.toContain(SECRET);
  });

  const staleRevision = JSON.stringify({
    path: 'lib/x.ts',
    startLine: 2,
    endLine: 3,
    expectedRevision: SECRET,
    newText: 'y',
  });

  const toolHints: Array<[string, string, string]> = [
    ['workspace_write_file', '[]', 'a whole JSON object with path and content'],
    ['workspace_write_file', `{"path":"x.ts","content":"${SECRET}`, 'several shorter files'],
    ['workspace_replace_lines', `{"path":"${SECRET}`, 'call workspace_write_file'],
    ['workspace_replace_lines', staleRevision, 'expectedRevision is the full revision'],
    ['workspace_patch_file', `${SECRET} is not an object`, 'a JSON object holding the patch'],
  ];

  it.each(toolHints)('advises how to fix %s input (row %#)', (toolName, rawInput, advice) => {
    const text = safeMessage(invalidInputFor(toolName, rawInput));

    expect(text).toMatch(/^Invalid /);
    expect(text).toContain(advice);
    expect(text).not.toContain(SECRET);
  });
});

describe('out-of-credit provider errors', () => {
  it('tells the person the AI account is out of credit instead of a generic failure', () => {
    const error = Object.assign(
      new Error('Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing.'),
      { statusCode: 400 },
    );
    expect(errs.toSafeStreamErrorMessage(error)).toMatch(/run out of credit/);
  });

  it('treats OpenAI quota errors the same way', () => {
    expect(errs.toSafeStreamErrorMessage(new Error('You exceeded your current quota'))).toMatch(/run out of credit/);
  });
});

describe('rejected key provider errors', () => {
  it('says the key was rejected and where to replace it', () => {
    const error = Object.assign(new Error('invalid x-api-key'), { statusCode: 401 });
    const message = errs.toSafeStreamErrorMessage(error);
    expect(message).toMatch(/rejected the key/);
    expect(message).toMatch(/Workspace keys/);
    expect(message).not.toMatch(/x-api-key/);
  });

  it('recognises a 401 even without a helpful message', () => {
    expect(errs.toSafeStreamErrorMessage(Object.assign(new Error('Unauthorized'), { statusCode: 401 }))).toMatch(
      /rejected the key/,
    );
  });
});

describe('for a Devr Cloud customer', () => {
  const failures = [
    failing('insufficient credit balance', 402),
    failing('invalid x-api-key', 401),
    failing('Forbidden', 403),
    failing('rate limit exceeded', 429),
    failing('model gpt-x not found', 404),
    failing('Invalid JSON response', 500),
    failing('network down', 500),
    failing('token limit reached', 400),
    failing('request timed out', 504),
    failing('boom', 500),
  ];

  it('says what happened without keys, providers or settings', () => {
    for (const failure of failures) {
      const shown = errs.toSafeStreamErrorMessage(failure, true);

      expect(mentionsSetup(shown)).toBe(false);
      expect(shown).not.toMatch(/Custom error/);
    }
  });

  it('keeps the guidance about keys in Community', () => {
    expect(errs.toSafeStreamErrorMessage(failing('invalid x-api-key', 401))).toMatch(/key/i);
  });

  it('answers a missing key as the AI not being available', () => {
    const cloud = errs.toMissingCredentialError('Anthropic', undefined, true);
    const community = errs.toMissingCredentialError('Anthropic');

    expect(cloud).toMatchObject({ status: 503, isRetryable: true });
    expect(mentionsSetup(cloud.message)).toBe(false);
    expect(community).toMatchObject({ status: 401, message: 'Invalid or missing API key' });
  });
});
