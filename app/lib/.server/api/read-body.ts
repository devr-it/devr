import * as apiErrors from './errors';

/*
 * Bounded body reading: a byte cap, a deadline, and the client's abort signal.
 *
 * The cap is applied to raw bytes as they stream in. Counting decoded string
 * length would under-count multi-byte UTF-8 (an emoji is two UTF-16 units but
 * four bytes) and let through the very payloads the cap is meant to stop. As
 * soon as the cap is passed the stream is cancelled, so neither a huge nor a
 * stalled upload is ever held in memory whole. Content-Length is only used to
 * refuse an honestly-declared oversize body up front; it never bounds the read.
 */

type BodyLimits = { maxBytes: number; timeoutMs?: number };

const ONE_MIB = 1 << 20;
const DEFAULT_LIMITS: BodyLimits = { maxBytes: ONE_MIB };
const FALLBACK_DEADLINE_MS = 15_000;

type StopReason = 'deadline' | 'client';

/** Remembers the first reason the read was cut short; check() throws the matching error. */
function readGuard(signal: AbortSignal, deadlineMs: number) {
  let stopped: StopReason | null = null;

  return {
    trip(reason: StopReason) {
      stopped ??= reason;
    },
    check() {
      if (stopped === 'deadline') {
        throw new apiErrors.RequestTimeoutError(deadlineMs);
      }

      if (stopped === 'client' || signal.aborted) {
        throw new apiErrors.RequestAbortedError();
      }
    },
  };
}

function declaredLength(request: Request): number {
  return Number(request.headers.get('content-length'));
}

export async function readBodyText(request: Request, options: BodyLimits = DEFAULT_LIMITS): Promise<string> {
  const cap = options.maxBytes;
  const deadlineMs = options.timeoutMs ?? FALLBACK_DEADLINE_MS;
  const tooLarge = () => new apiErrors.PayloadTooLargeError(cap);

  const announced = declaredLength(request);

  if (Number.isFinite(announced) && announced > cap) {
    throw tooLarge();
  }

  const stream = request.body;

  if (stream === null) {
    return '';
  }

  const source = stream.getReader();

  const cancelSource = () => {
    source.cancel().catch(() => undefined);
  };

  const guard = readGuard(request.signal, deadlineMs);

  const stop = (reason: StopReason) => {
    guard.trip(reason);
    cancelSource();
  };

  const handleClientAbort = () => stop('client');
  const timer = setTimeout(() => stop('deadline'), deadlineMs);
  request.signal.addEventListener('abort', handleClientAbort, { once: true });

  // Stream mode keeps a multi-byte character that straddles two chunks intact.
  const utf8 = new TextDecoder();

  let text = '';
  let byteCount = 0;

  try {
    while (true) {
      guard.check();

      const step = await source.read();
      guard.check();

      if (step.done) {
        text += utf8.decode();
        break;
      }

      byteCount += step.value.byteLength;

      if (byteCount > cap) {
        cancelSource();
        throw tooLarge();
      }

      text += utf8.decode(step.value, { stream: true });
    }
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener('abort', handleClientAbort);
    source.releaseLock();
  }

  return text;
}

/**
 * JSON variant with the same limits. Empty or broken JSON is a client error,
 * reported as a 400 instead of the 500 request.json() would surface.
 */
export async function readJsonBody<T = unknown>(request: Request, options: BodyLimits = DEFAULT_LIMITS): Promise<T> {
  const raw = await readBodyText(request, options);

  if (raw.trim() === '') {
    throw new apiErrors.ValidationError('Expected a JSON object in the request body.');
  }

  try {
    return JSON.parse(raw) as T;
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : 'could not parse body';
    throw new apiErrors.ValidationError('The request body is not valid JSON.', [detail]);
  }
}
