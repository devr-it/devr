import type * as router from 'react-router';
import { z } from 'zod';
import * as apiErrors from '~/lib/.server/api/errors';
import { createFixedWindowLimiter } from '~/lib/.server/api/fixed-window';
import * as bodyReader from '~/lib/.server/api/read-body';
import * as security from '~/lib/security';
import * as webTools from '~/lib/services/webTools.server';
import { isReadable } from '~/utils/userMessage';

/*
 * POST /api/web-search
 *
 *   { operation: "search", query, limit? }  -> keyless web search
 *   { url }                                 -> read one public page
 *
 * Bodies are tiny, so the read is capped at 4 KB. Each client address gets a
 * small per-minute budget per operation. The page fetch itself is guarded
 * against private addresses in webTools.server.
 */

const BODY_BYTE_LIMIT = 4_096;
const WINDOW_MS = 60_000;

const limiters = {
  search: createFixedWindowLimiter({ limit: 20, windowMs: WINDOW_MS }),
  fetch: createFixedWindowLimiter({ limit: 30, windowMs: WINDOW_MS }),
};

type Operation = keyof typeof limiters;

const SEARCH_OPERATION = 'search';
const queryText = z.string().trim().min(1).max(500);
const resultCount = z.number().int().min(1).max(10);

const searchBody = z.strictObject({
  operation: z.literal(SEARCH_OPERATION),
  query: queryText,
  limit: resultCount.optional(),
});

const fetchBody = z.object({ url: z.string().min(1).max(2_048) }).strict();

/** The first validation message, or `fallback` when zod gave none. */
const firstIssue = (error: z.ZodError, fallback: string) => error.issues[0]?.message ?? fallback;

const fail = (message: string, status: number, headers?: HeadersInit) =>
  Response.json({ error: message }, { status, headers });

function isJsonRequest(request: Request): boolean {
  const mediaType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  return mediaType === 'application/json';
}

function wantsSearch(body: unknown): boolean {
  return typeof body === 'object' && body !== null && (body as { operation?: unknown }).operation === SEARCH_OPERATION;
}

/** A 429 response when the caller is over budget for `operation`, else undefined. */
function overBudget(request: Request, context: unknown, operation: Operation): Response | undefined {
  const client = security.getTrustedClientIP(request, context) ?? 'unidentified-client';
  const verdict = limiters[operation].take(`${client}:${operation}`);

  if (verdict.allowed) {
    return undefined;
  }

  return fail('Rate limit exceeded. Try again later.', 429, { 'Retry-After': String(verdict.retryAfterSeconds) });
}

function failureResponse(thrown: unknown): Response {
  if (thrown instanceof apiErrors.ApiError) {
    return fail(thrown.message, thrown.status);
  }

  const reason = thrown instanceof Error ? thrown.message : 'Web operation failed';
  console.error('Web tool error:', reason);

  return fail(
    isReadable(reason) ? reason : 'The web page or search could not be reached.',
    /timed out/i.test(reason) ? 504 : 502,
  );
}

async function runSearch(body: unknown, request: Request, context: unknown): Promise<Response> {
  const checked = searchBody.safeParse(body);

  if (!checked.success) {
    return fail(firstIssue(checked.error, 'Invalid search request'), 400);
  }

  const limited = overBudget(request, context, 'search');

  if (limited) {
    return limited;
  }

  const { query, limit = 8 } = checked.data;
  const results = await webTools.webSearch(query, limit);

  return Response.json({ success: true, data: { query, source: 'DuckDuckGo', results } });
}

async function runFetch(body: unknown, request: Request, context: unknown): Promise<Response> {
  const checked = fetchBody.safeParse(body);

  if (!checked.success) {
    return fail(firstIssue(checked.error, 'URL is required'), 400);
  }

  const { url } = checked.data;

  try {
    webTools.validatePublicHttpUrl(url);
  } catch (refused) {
    return fail(refused instanceof Error ? refused.message : 'URL is not allowed', 400);
  }

  const limited = overBudget(request, context, 'fetch');

  if (limited) {
    return limited;
  }

  return Response.json({ success: true, data: await webTools.webFetch(url) });
}

export async function action({ request, context }: router.ActionFunctionArgs) {
  const method = request.method;

  if (method !== 'POST') {
    return fail('Method not allowed', 405, { Allow: 'POST' });
  }

  if (!isJsonRequest(request)) {
    return fail('Content-Type must be application/json', 415);
  }

  try {
    const body = await bodyReader.readJsonBody(request, { maxBytes: BODY_BYTE_LIMIT });
    const run = wantsSearch(body) ? runSearch : runFetch;

    return await run(body, request, context);
  } catch (thrown) {
    return failureResponse(thrown);
  }
}
