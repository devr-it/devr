/*
 * Reading the prompt enhancer's streamed answer (routes/api.enhancer.ts),
 * apart from React so the rules can be tested on their own.
 */

/**
 * Written into the stream by the enhancer route when the model provider
 * rate-limits it after the response has started. Must match the route.
 */
export const RATE_LIMIT_STREAM_MARKER = '\u0000devr-prompt-enhancer-rate-limited\u0000';

export const RATE_LIMITED_MESSAGE = 'Too many prompts improved in a row. Wait a moment and try again.';

export interface StreamedText {
  /** True once the rate-limit marker has arrived. */
  rateLimited: boolean;

  /** What can be shown: the text without any tail that may be the start of the marker. */
  visible: string;
}

/**
 * Splits the text received so far into what may be shown now. A tail that
 * could still grow into the rate-limit marker is held back until the next
 * chunk shows otherwise, so marker fragments never reach the prompt box.
 */
export function readStreamedText(received: string): StreamedText {
  if (received.includes(RATE_LIMIT_STREAM_MARKER)) {
    return { rateLimited: true, visible: received.slice(0, received.indexOf(RATE_LIMIT_STREAM_MARKER)) };
  }

  const longest = Math.min(received.length, RATE_LIMIT_STREAM_MARKER.length - 1);

  for (let length = longest; length > 0; length--) {
    if (RATE_LIMIT_STREAM_MARKER.startsWith(received.slice(received.length - length))) {
      return { rateLimited: false, visible: received.slice(0, received.length - length) };
    }
  }

  return { rateLimited: false, visible: received };
}

/** The toast for a failed enhancement. */
export function failureToast(statusCode: number | undefined, message: string): string {
  if (statusCode === 429 || /rate limit|too many requests/i.test(message)) {
    return RATE_LIMITED_MESSAGE;
  }

  return `Unable to enhance prompt: ${message}`;
}

/** The `message` of a JSON error body, else a sentence naming the HTTP status. */
export async function failedResponseMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();

    if (body && typeof body === 'object' && typeof (body as { message?: unknown }).message === 'string') {
      return (body as { message: string }).message;
    }
  } catch {
    // Not JSON: the status has to do.
  }

  return `Prompt enhancement failed (HTTP ${response.status})`;
}
