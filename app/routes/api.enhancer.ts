import type * as ai from 'ai';
import type * as router from 'react-router';
import * as apiErrors from '~/lib/.server/api/errors';
import * as bodyReader from '~/lib/.server/api/read-body';
import * as schemas from '~/lib/.server/api/schemas';
import { prepareSideCall } from '~/lib/.server/chat/ai-access';
import * as modelStream from '~/lib/.server/llm/orchestration/stream-text';
import { buildEnhancerPrompt, ENHANCER_SYSTEM } from '~/lib/.server/llm/prompts/team-prompts';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import * as cookieSettings from '~/lib/api/cookies';
import * as messageFormat from '~/lib/common/messages/conversation';
import { editionName } from '~/lib/edition';
import { RATE_LIMIT_STREAM_MARKER, RATE_LIMITED_MESSAGE } from '~/lib/hooks/prompt-enhancer-stream';
import * as security from '~/lib/security';

/*
 * POST /api/enhancer: rewrites the person's prompt into a clearer one and
 * streams back the new text as plain UTF-8. The body is size-limited and
 * validated before anything else. Keys, spending limits and usage follow the
 * chat's rules (ai-access.ts): in team mode the key policy and the daily and
 * monthly limits are checked before the model is called and the call is
 * recorded; solo mode uses the caller's cookie keys.
 * A provider rate limit that arrives after streaming began is signalled with
 * a marker the client recognises, since the status line is already sent.
 */

type StreamPart = { type: string; text?: string; error?: unknown };

/** The task name this call's usage is recorded under. */
const ENHANCE_TASK = 'enhance';

const RATE_LIMIT_WORDING = /rate limit|too many requests|\b429\b/i;

/** True for a provider error that means "slow down" rather than "broken". */
function isRateLimited(failure: unknown): boolean {
  if (!failure || typeof failure !== 'object') {
    return false;
  }

  const { statusCode, message } = failure as { statusCode?: unknown; message?: unknown };

  if (statusCode === 429) {
    return true;
  }

  return typeof message === 'string' && RATE_LIMIT_WORDING.test(message);
}

/** The model's text deltas as bytes, ending early with the marker on a rate limit. */
function textOnly(parts: ReadableStream<StreamPart>): ReadableStream<Uint8Array> {
  const source = parts.getReader();
  const utf8 = new TextEncoder();

  // Reads parts until one produces output (or the stream ends); returns what to emit.
  async function nextChunk(): Promise<{ bytes?: Uint8Array; end: boolean }> {
    while (true) {
      const step = await source.read();

      if (step.done) {
        return { end: true };
      }

      const part = step.value;

      if (part.type === 'text-delta' && part.text !== undefined) {
        return { bytes: utf8.encode(part.text), end: false };
      }

      if (part.type === 'error' && isRateLimited(part.error)) {
        await source.cancel();
        return { bytes: utf8.encode(RATE_LIMIT_STREAM_MARKER), end: true };
      }
    }
  }

  return new ReadableStream<Uint8Array>({
    pull: async (sink) => {
      try {
        const chunk = await nextChunk();

        if (chunk.bytes) {
          sink.enqueue(chunk.bytes);
        }

        if (chunk.end) {
          sink.close();
        }
      } catch (failure) {
        sink.error(failure);
      }
    },
    cancel: (reason) => source.cancel(reason),
  });
}

async function enhancePrompt({ context, request }: router.ActionFunctionArgs) {
  let body: schemas.EnhancerRequest;

  try {
    const raw = await bodyReader.readJsonBody(request, { maxBytes: schemas.REQUEST_LIMITS.MAX_LLMCALL_BODY_BYTES });
    body = schemas.parseBody(schemas.enhancerRequestSchema, raw, 'enhancer');
  } catch (failure) {
    return apiErrors.toApiErrorResponse(failure);
  }

  const cookieHeader = request.headers.get('Cookie');
  const env = context.cloudflare?.env;

  const teamEnv = getTeamEnv(context);
  const teamUser = isTeamModeConfigured(teamEnv) ? (context.teamUser ?? undefined) : undefined;

  /* ---------- keys, spending limits and the edition's allowance, before any model call (same rules as the chat) ---------- */

  // Rewriting a prompt is a side task, so the fast model for the chosen service is enough.
  const call = await prepareSideCall({
    teamEnv,
    teamUser,
    env,
    cookieHeader,
    routeTask: 'enhance',
    usageTask: ENHANCE_TASK,
    picked: { model: body.model, provider: body.provider.name },
    projectId: body.projectId,
  });

  if (call instanceof apiErrors.ApiError) {
    return apiErrors.toApiErrorResponse(call);
  }

  const { model, provider, apiKeys } = call;

  const header = `[Model: ${model}]\n\n[Provider: ${provider}]`;

  const prompt = messageFormat.createMessage({
    role: 'user',
    text: `${header}\n\n${buildEnhancerPrompt(body.message)}`,
  }) as unknown as Omit<ai.UIMessage, 'id'>;

  try {
    const reply = await modelStream.streamText({
      messages: [prompt],
      env: env as Env,
      apiKeys,
      providerSettings: cookieSettings.getProviderSettingsFromCookie(cookieHeader),
      options: {
        system: ENHANCER_SYSTEM,
        abortSignal: request.signal,

        // Recorded as soon as the model has answered, so leaving before the last words are sent still counts.
        onStepEnd: ({ usage }) => call.record(usage),
      },
    });

    const headers = { 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'Cache-Control': 'no-cache' };

    return new Response(textOnly(reply.fullStream as ReadableStream<StreamPart>), { status: 200, headers });
  } catch (failure) {
    if (isRateLimited(failure)) {
      return apiErrors.toApiErrorResponse(
        new apiErrors.ApiError(RATE_LIMITED_MESSAGE, {
          code: 'rate_limited',
          status: 429,
          isRetryable: true,
          provider,
          cause: failure,
        }),
        provider,
      );
    }

    const reason = failure instanceof Error ? failure.message : '';

    if (reason.includes('API key')) {
      return apiErrors.toApiErrorResponse(
        apiErrors.toMissingCredentialError(provider, reason, editionName(teamEnv) === 'cloud'),
      );
    }

    return apiErrors.toApiErrorResponse(failure, provider);
  }
}

export const action = security.withSecurity(enhancePrompt, { allowedMethods: ['POST'] });
