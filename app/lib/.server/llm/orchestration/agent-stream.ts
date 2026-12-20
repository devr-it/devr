import * as ai from 'ai';
import { parsePrintedToolCalls } from './printed-tool-calls';

/*
 * Model wrappers used for agent steps, and the policy for retrying a step.
 *
 *  withAgentToolCallRecovery  When a step must call a tool but the model replies
 *                             in words, salvage a call it printed as JSON, or
 *                             ask again once with a correction.
 *  withAgentStreamDeadlines   Gives every provider attempt its own timers and
 *                             abort signal, so a stalled reply is cut off and
 *                             the step can be retried cleanly.
 *  createAgentStreamRecovery  The streamText onError hook: which failures get
 *                             the one retry a request is allowed.
 */

type ModelObject = ReturnType<typeof ai.wrapLanguageModel>;
type LanguageModel = ai.LanguageModel;
type RetryHook = ai.StreamTextOnErrorRetryCallback;
type CallOptions = Parameters<ModelObject['doStream']>[0];
type StreamResult = Awaited<ReturnType<ModelObject['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
type PartSink = ReadableStreamDefaultController<StreamPart>;
type ForcedChoice = { type: 'required' } | { type: 'tool'; toolName: string };

export interface AttemptLimits {
  /** Longest wait for the first piece of content. */
  firstMs: number;

  /** Longest silence between two pieces of content. */
  idleMs: number;

  /** Longest a whole attempt may take. */
  attemptMs: number;
}

const DEFAULT_LIMITS: AttemptLimits = { firstMs: 120_000, idleMs: 120_000, attemptMs: 300_000 };

/** How many replies a forced step may get: the original and one corrected retry. */
const MAX_REPLIES = 2;

/** Part kinds that prove the provider is still producing output (they reset the idle timer). */
const PROGRESS_PART_TYPES = new Set([
  'text-delta',
  'reasoning-delta',
  'tool-input-start',
  'tool-input-delta',
  'tool-call',
]);

const ignoreRejection = () => undefined;

const anySignal = (own: AbortSignal, outer?: AbortSignal) => (outer ? AbortSignal.any([outer, own]) : own);

/*
 * Returns the model with doStream swapped out. A Proxy is used rather than an
 * object spread because providers expose fields such as provider and modelId
 * as class getters; a spread copy loses them and the SDK then throws
 * "Cannot read properties of undefined (reading 'split')" before sending.
 */
export function replaceDoStream<M extends object>(model: M, override: { doStream: unknown }): M {
  const handler: ProxyHandler<M> = {
    get(target, key) {
      return key === 'doStream' ? override.doStream : Reflect.get(target, key, target);
    },
  };

  return new Proxy(model, handler);
}

/** Applies a doStream wrapper to a model object; a model referenced by id string passes through. */
function interceptStream<T extends LanguageModel>(
  model: T,
  wrapper: (inner: ModelObject, options: CallOptions) => Promise<StreamResult>,
): T {
  if (typeof model !== 'object') {
    return model;
  }

  const inner = ai.wrapLanguageModel({ model, middleware: [] });
  const doStream = (options: CallOptions) => wrapper(inner, options);

  return replaceDoStream(inner, { doStream }) as unknown as T;
}

/* ------------------------------------------------------------------------ */
/* Forced tool calls                                                         */
/* ------------------------------------------------------------------------ */

function asForcedChoice(choice: CallOptions['toolChoice']): ForcedChoice | undefined {
  switch (choice?.type) {
    case 'required':
    case 'tool':
      return choice;
    default:
      return undefined;
  }
}

const CUT_OFF_NOTE =
  'Your last reply was cut off in the middle of a tool call. Skip any introduction and send a single short call. Break a big edit up: send a first small piece that is valid on its own, then the others one call at a time. Ten lines of code or so is enough for this one.';

const NO_CALL_NOTE = 'Your last reply had to be a tool call and was not.';

const PRINTED_CALL_FALLBACK =
  'Only if you have no way to call tools, reply with one whole JSON object, {"name":"<tool name>","parameters":{...}}, and nothing else. Devr can validate and recover that call.';

function retryNote(choice: ForcedChoice, cutOff: boolean): string {
  const which = choice.type === 'tool' ? `Call ${choice.toolName}.` : 'Call an available tool.';

  return `${cutOff ? CUT_OFF_NOTE : NO_CALL_NOTE} ${which} Make it a real tool call with the input its schema asks for. ${PRINTED_CALL_FALLBACK}`;
}

/** Puts the note at the end of the leading system message, or adds a system message for it. */
function promptWithNote(prompt: CallOptions['prompt'], note: string): CallOptions['prompt'] {
  const head = prompt[0];

  if (head?.role !== 'system') {
    return [{ role: 'system', content: note }, ...prompt];
  }

  return [{ ...head, content: `${head.content}\n\n${note}` }, ...prompt.slice(1)];
}

const meetsChoice = (part: StreamPart, choice: ForcedChoice) =>
  part.type === 'tool-call' && (choice.type === 'required' || part.toolName === choice.toolName);

/** A provider's token counts in the shape the SDK reports (what the spend meter reads). */
function asSdkUsage(usage: Extract<StreamPart, { type: 'finish' }>['usage']): Partial<ai.LanguageModelUsage> {
  return {
    inputTokens: usage?.inputTokens?.total,
    outputTokens: usage?.outputTokens?.total,
    inputTokenDetails: {
      noCacheTokens: usage?.inputTokens?.noCache,
      cacheReadTokens: usage?.inputTokens?.cacheRead,
      cacheWriteTokens: usage?.inputTokens?.cacheWrite,
    },
  };
}

/**
 * Consumes one provider reply. Until a part satisfies the forced choice,
 * everything is buffered; once one does, the buffer is flushed and later parts
 * go straight to `emit`. Reading ends at the finish part.
 */
class ReplyScan {
  buffered: StreamPart[] = [];
  satisfied = false;
  finished = false;
  errored = false;
  cutOff = false;

  /** What the reply used, once it has finished. */
  usage: Partial<ai.LanguageModelUsage> | undefined;

  constructor(
    private readonly _choice: ForcedChoice,
    private readonly _emit: (part: StreamPart) => void,
  ) {}

  /** Returns false once the reply has finished and nothing more should be read. */
  take(part: StreamPart): boolean {
    if (!this.satisfied && meetsChoice(part, this._choice)) {
      this.satisfied = true;

      for (const earlier of this.buffered.splice(0)) {
        this._emit(earlier);
      }
    }

    if (this.satisfied) {
      this._emit(part);
    } else {
      this.buffered.push(part);
    }

    this.errored ||= part.type === 'error';

    if (part.type === 'finish') {
      this.finished = true;
      this.cutOff = part.finishReason.unified === 'length';
      this.usage = asSdkUsage(part.usage);

      return false;
    }

    return true;
  }

  /** Finished normally, without an error and without the call that was required. */
  get repliedInWords() {
    return this.finished && !this.satisfied && !this.errored;
  }
}

/** Marks a call that was read out of the reply text rather than sent as a call. */
const RECOVERED_FROM_TEXT = { devr: { recoveredFromText: true } };

/** Rebuilds a words-only reply as a tool-call reply from the JSON calls it printed; undefined if none. */
function salvagePrintedCalls(
  buffered: StreamPart[],
  tools: CallOptions['tools'],
  choice: ForcedChoice,
): StreamPart[] | undefined {
  const finishPart = buffered.find((part) => part.type === 'finish');

  if (finishPart?.type !== 'finish') {
    return undefined;
  }

  const printed = buffered.map((part) => (part.type === 'text-delta' ? part.delta : '')).join('');

  const callable: string[] = [];

  for (const entry of tools ?? []) {
    if (entry.type === 'function') {
      callable.push(entry.name);
    }
  }

  const found = parsePrintedToolCalls(printed, callable, choice.type === 'tool' ? choice.toolName : undefined);

  if (!found.length) {
    return undefined;
  }

  const kept = buffered.filter((part) => part.type !== 'finish' && !part.type.startsWith('text-'));

  const calls = found.map((call): StreamPart => ({
    type: 'tool-call',
    toolCallId: ai.generateId(),
    toolName: call.name,
    input: JSON.stringify(call.input),
    providerMetadata: RECOVERED_FROM_TEXT,
  }));

  return [...kept, ...calls, { ...finishPart, finishReason: { unified: 'tool-calls', raw: 'recovered-tool-calls' } }];
}

/**
 * For steps whose tool choice forces a call: salvages complete JSON calls the
 * model printed as text, otherwise asks once more with a correction (the
 * retry hook gets the usage of the discarded reply, which was paid for). Salvaged
 * calls still pass the normal input validation and approval path.
 */
export function withAgentToolCallRecovery(
  base: LanguageModel,
  announceRetry: (discarded?: Partial<ai.LanguageModelUsage>) => void,
) {
  return interceptStream(base, async (inner, options) => {
    const choice = asForcedChoice(options.toolChoice);

    if (!choice) {
      return inner.doStream(options);
    }

    const halt = new AbortController();
    const abortSignal = anySignal(halt.signal, options.abortSignal);
    const opening = await inner.doStream({ ...options, abortSignal });

    let activeReader: ReadableStreamDefaultReader<StreamPart> | undefined;
    let consumerGone = false;

    const relay = async (out: PartSink) => {
      let cutOff = false;

      for (let replyNumber = 1; replyNumber <= MAX_REPLIES; replyNumber++) {
        const reply =
          replyNumber === 1
            ? opening
            : await inner.doStream({
                ...options,
                prompt: promptWithNote(options.prompt, retryNote(choice, cutOff)),
                abortSignal,
              });

        if (consumerGone) {
          await reply.stream.cancel();
          return;
        }

        const scan = new ReplyScan(choice, (part) => out.enqueue(part));
        const replyReader = reply.stream.getReader();
        activeReader = replyReader;

        for (let more = true; more && !consumerGone;) {
          const step = await replyReader.read();

          if (step.done) {
            break;
          }

          more = scan.take(step.value);

          if (!more) {
            replyReader.cancel().catch(ignoreRejection);
          }
        }

        replyReader.releaseLock();
        activeReader = undefined;

        if (consumerGone) {
          return;
        }

        if (scan.repliedInWords) {
          const salvaged = salvagePrintedCalls(scan.buffered, options.tools, choice);

          if (salvaged) {
            salvaged.forEach((part) => out.enqueue(part));
            out.close();

            return;
          }

          if (replyNumber < MAX_REPLIES) {
            cutOff = scan.cutOff;
            announceRetry(scan.usage);
            continue;
          }
        }

        scan.buffered.forEach((part) => out.enqueue(part));
        out.close();

        return;
      }
    };

    const stream = new ReadableStream<StreamPart>({
      async start(out) {
        try {
          await relay(out);
        } catch (error) {
          activeReader?.cancel(error).catch(ignoreRejection);

          if (!consumerGone) {
            out.enqueue({ type: 'error', error });
            out.close();
          }
        }
      },
      cancel: async (reason) => {
        consumerGone = true;
        halt.abort(reason);
        await activeReader?.cancel(reason);
      },
    });

    return { ...opening, stream };
  });
}

/* ------------------------------------------------------------------------ */
/* Per-attempt deadlines                                                     */
/* ------------------------------------------------------------------------ */

const timedOut = () => new DOMException('Agent model response timed out.', 'TimeoutError');

/** Timers and abort signal for one provider attempt. */
function startAttemptClock(limits: AttemptLimits, outer: AbortSignal | undefined) {
  const own = new AbortController();
  const attemptSignal = anySignal(own.signal, outer);
  const expire = () => own.abort(timedOut());

  let quietTimer = setTimeout(expire, limits.firstMs);

  const totalTimer = setTimeout(expire, limits.attemptMs);

  let failOnAbort: () => void = ignoreRejection;

  /** Never resolves; rejects with the abort reason as soon as the attempt is aborted. */
  const abortion = new Promise<never>((_resolve, reject) => {
    failOnAbort = () => reject(attemptSignal.reason);
  });

  // Nothing may be awaiting it at the moment it rejects; keep that from being reported as unhandled.
  abortion.catch(ignoreRejection);

  if (attemptSignal.aborted) {
    failOnAbort();
  } else {
    attemptSignal.addEventListener('abort', failOnAbort, { once: true });
  }

  let finished = false;

  return {
    signal: attemptSignal,
    abortion,
    abort: (reason: unknown) => own.abort(reason),
    get stopped() {
      return finished;
    },
    sawProgress() {
      if (finished || attemptSignal.aborted) {
        return;
      }

      clearTimeout(quietTimer);
      quietTimer = setTimeout(expire, limits.idleMs);
    },
    stop() {
      finished = true;
      [quietTimer, totalTimer].forEach(clearTimeout);
      attemptSignal.removeEventListener('abort', failOnAbort);
    },
  };
}

/** A reply consisting of nothing but one error part. */
function errorOnly(error: unknown): StreamResult {
  const stream = new ReadableStream<StreamPart>({
    start(out) {
      out.enqueue({ type: 'error', error });
      out.close();
    },
  });

  return { stream };
}

/** Gives each provider attempt its own deadlines and signal, so a timed-out attempt can be retried afresh. */
export function withAgentStreamDeadlines(model: LanguageModel, limits: AttemptLimits = DEFAULT_LIMITS) {
  return interceptStream(model, async (inner, options) => {
    const clock = startAttemptClock(limits, options.abortSignal);

    let reply: StreamResult;

    try {
      reply = await Promise.race([inner.doStream({ ...options, abortSignal: clock.signal }), clock.abortion]);
    } catch (error) {
      clock.stop();
      return errorOnly(error);
    }

    const source = reply.stream.getReader();

    const stream = new ReadableStream<StreamPart>({
      async pull(out) {
        if (clock.stopped) {
          return;
        }

        let next: ReadableStreamReadResult<StreamPart>;

        try {
          next = await Promise.race([source.read(), clock.abortion]);
        } catch (error) {
          clock.stop();
          source.cancel(error).catch(ignoreRejection);
          out.enqueue({ type: 'error', error });
          out.close();

          return;
        }

        if (next.done) {
          clock.stop();
          source.releaseLock();
          out.close();

          return;
        }

        const part = next.value;

        /*
         * Close right after finish: if the connection drops once the reply is
         * complete, that must not turn into an error that replays the step.
         */
        if (part.type === 'finish') {
          clock.stop();
          out.enqueue(part);
          out.close();
          source.cancel().catch(ignoreRejection);

          return;
        }

        if (PROGRESS_PART_TYPES.has(part.type)) {
          clock.sawProgress();
        }

        out.enqueue(part);
      },
      cancel: async (reason) => {
        clock.abort(reason);
        clock.stop();
        await source.cancel(reason);
      },
    });

    return { ...reply, stream };
  });
}

/* ------------------------------------------------------------------------ */
/* Retry policy                                                              */
/* ------------------------------------------------------------------------ */

type RetryReason = 'tool-call' | 'provider';

const TRANSIENT_MESSAGE = /network|fetch failed|connection|timed?\s*out|timeout/;

function describeFailure(error: unknown) {
  const fields = (error ?? {}) as { name?: unknown; statusCode?: unknown };

  return {
    name: fields.name,
    status: typeof fields.statusCode === 'number' ? fields.statusCode : undefined,
    text: error instanceof Error ? error.message.toLowerCase() : '',
  };
}

/** Which kind of retry a failed step deserves; undefined when trying again would not help. */
function classifyFailure(error: unknown): RetryReason | undefined {
  if (ai.ToolChoiceViolationError.isInstance(error)) {
    // Hitting the output limit mid-call would simply happen again.
    return error.finishReason === 'length' ? undefined : 'tool-call';
  }

  const { name, status, text } = describeFailure(error);

  // Cancelled by the person, or refused outright by the provider (bad key, quota, invalid input).
  if (name === 'AbortError' || (status !== undefined && status >= 400 && status < 500)) {
    return undefined;
  }

  if (name === 'TimeoutError' || (status !== undefined && status >= 500) || TRANSIENT_MESSAGE.test(text)) {
    return 'provider';
  }

  return undefined;
}

/**
 * streamText onError hook allowing one retry per request. The SDK holds tool
 * inputs back until an attempt succeeds, so earlier steps are kept on retry.
 */
/** The hook's answer for 'try this step again'. */
const RETRY_ONCE = { retry: true } as const;

export function createAgentStreamRecovery(onRetry: (reason: RetryReason) => void) {
  let spent = false;
  let earliest: unknown;

  const onError: RetryHook = ({ error }) => {
    earliest ??= error;

    const reason = spent ? undefined : classifyFailure(error);

    if (!reason) {
      return undefined;
    }

    spent = true;
    onRetry(reason);

    return RETRY_ONCE;
  };

  return {
    onError,

    /** The failure to report: the first one since the last good step, else the one given. */
    getError: (error: unknown) => earliest ?? error,

    stepSucceeded() {
      earliest = undefined;
    },
  };
}

/** Recovery wraps the timed provider so a corrected attempt gets a fresh deadline. */
export function configureAgentStream(model: LanguageModel, timed: boolean, retry?: () => void) {
  const provider = timed ? withAgentStreamDeadlines(model) : model;
  return retry ? withAgentToolCallRecovery(provider, retry) : provider;
}
