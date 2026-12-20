/*
 * "Improve my prompt": streams a rewritten prompt from /api/enhancer into
 * the prompt box as it arrives.
 *
 * Only the latest request counts. Starting another, resetting or unmounting
 * aborts the one before, and an aborted request never touches the prompt
 * box again. When the latest request fails, what the person typed is put
 * back. A response that goes quiet for two minutes is given up on quietly.
 */
import * as React from 'react';
import { toast as notify } from 'react-toastify';
import { failedResponseMessage, failureToast, RATE_LIMITED_MESSAGE, readStreamedText } from './prompt-enhancer-stream';
import { chatId as currentProjectId } from '~/lib/stores/conversation/active-chat';
import type { ProviderInfo as Vendor } from '~/types/model';
import { createScopedLogger as scopedLogger } from '~/utils/logger';
import { userMessage } from '~/utils/userMessage';

const log = scopedLogger('PromptEnhancer');

/** How long the server may stay silent before the attempt is dropped. */
const QUIET_LIMIT_MS = 2 * 60 * 1000;

const ENHANCER_URL = '/api/enhancer';

type Draft = (value: string) => void;

/** A failure that carries the HTTP status that caused it, when there was one. */
class EnhanceFailure extends Error {
  constructor(
    message: string,
    readonly statusCode?: number,
  ) {
    super(message);
  }
}

/** Drops `attempt` once QUIET_LIMIT_MS pass without a call to `alive()`. */
function silenceGuard(attempt: AbortController) {
  let pending: number | ReturnType<typeof setTimeout> | null = null;

  const halt = () => pending !== null && globalThis.clearTimeout(pending);

  const alive = () => {
    halt();
    pending = globalThis.setTimeout(
      () => attempt.abort(new DOMException('Prompt enhancement timed out', 'TimeoutError')),
      QUIET_LIMIT_MS,
    );
  };

  alive();

  return { alive, halt };
}

/** Throws the rate-limit failure when the server put its marker in the text. */
function assertNotRateLimited(text: string) {
  const parsed = readStreamedText(text);

  if (parsed.rateLimited) {
    throw new EnhanceFailure(RATE_LIMITED_MESSAGE, 429);
  }

  return parsed.visible;
}

/**
 * Reads the streamed rewrite, handing every readable prefix to `onText`.
 * Resolves with the whole decoded body.
 */
async function readRewrite(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onText: Draft,
  onProgress: () => void,
) {
  // fatal: a broken UTF-8 sequence fails the request instead of showing replacement characters.
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const source = body.getReader();
  const cancelSource = () => void source.cancel().catch(() => undefined);

  let soFar = '';

  signal.addEventListener('abort', cancelSource, { once: true });

  try {
    let step = await source.read();
    signal.throwIfAborted();

    while (!step.done) {
      onProgress();
      soFar += utf8.decode(step.value, { stream: true });
      onText(assertNotRateLimited(soFar));
      step = await source.read();
      signal.throwIfAborted();
    }
  } finally {
    signal.removeEventListener('abort', cancelSource);
    source.releaseLock();
  }

  soFar += utf8.decode();
  assertNotRateLimited(soFar);

  return soFar;
}

export const usePromptEnhancer = () => {
  const [phase, setPhase] = React.useState<{ busy: boolean; done: boolean }>({ busy: false, done: false });
  const current = React.useRef<AbortController | null>(null);
  const beforeRewrite = React.useRef<string | null>(null);

  const markDone = (done: boolean) => setPhase((prev) => (prev.done === done ? prev : { ...prev, done }));
  const markBusy = (busy: boolean) => setPhase((prev) => (prev.busy === busy ? prev : { ...prev, busy }));

  const dropCurrent = () => {
    const attempt = current.current;
    current.current = null;
    attempt?.abort();
  };

  const resetEnhancer = React.useCallback(() => {
    dropCurrent();
    beforeRewrite.current = null;
    setPhase({ busy: false, done: false });
  }, []);

  /** Puts back what the person typed before the last improvement. */
  const undoEnhancement = React.useCallback((setInput: Draft) => {
    const original = beforeRewrite.current;
    beforeRewrite.current = null;

    if (original !== null) {
      setInput(original);
    }

    markDone(false);
  }, []);

  React.useEffect(() => dropCurrent, []);

  async function enhancePrompt(
    input: string,
    setInput: Draft,
    model: string,
    provider: Vendor,
    apiKeys?: Record<string, string>,
  ) {
    current.current?.abort();

    const attempt = new AbortController();
    const guard = silenceGuard(attempt);
    const isLatest = () => current.current === attempt;

    current.current = attempt;
    beforeRewrite.current = input;
    setPhase({ busy: true, done: false });

    let lastShown = '';

    const display = (text: string) => {
      if (text === lastShown || !text.trim()) {
        return;
      }

      lastShown = text;
      setInput(text);
    };

    try {
      const payload = { message: input, model, provider, apiKeys, projectId: currentProjectId.get() || undefined };

      const reply = await fetch(ENHANCER_URL, {
        method: 'POST',
        body: JSON.stringify(payload),
        signal: attempt.signal,
      });
      attempt.signal.throwIfAborted();
      guard.alive();

      if (!reply.body || !reply.ok) {
        throw new EnhanceFailure(await failedResponseMessage(reply), reply.status);
      }

      display(await readRewrite(reply.body, attempt.signal, display, guard.alive));
      markDone(lastShown !== '');
    } catch (cause) {
      if (isLatest()) {
        // Already aborted here means the quiet limit hit: restore the draft without a toast.
        const timedOut = attempt.signal.aborted;

        attempt.abort();
        setInput(input);
        log.error('Prompt enhancement failed', cause);

        if (!timedOut) {
          const detail = userMessage(cause, 'Please try again.');
          notify.error(failureToast((cause as { statusCode?: number } | null)?.statusCode, detail));
        }
      }
    } finally {
      guard.halt();

      if (isLatest()) {
        current.current = null;
        markBusy(false);
      }
    }
  }

  return {
    enhancingPrompt: phase.busy,
    promptEnhanced: phase.done,
    enhancePrompt,
    resetEnhancer,
    undoEnhancement,
  };
};
