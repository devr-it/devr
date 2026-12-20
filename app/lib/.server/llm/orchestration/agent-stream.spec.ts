/*
 * The agent's model wrappers and retry rule, tested at two levels:
 *  - directly, by calling the wrapped model's doStream and collecting parts;
 *  - inside a real streamText run, where the SDK validates and executes tools.
 */
import {
  ToolChoiceViolationError,
  isStepCount,
  jsonSchema,
  streamText,
  tool,
  toUIMessageStream,
  type LanguageModel,
  type TextStreamPart,
  type ToolSet,
} from 'ai';
import { MockLanguageModelV4 as FakeModel } from 'ai/test';
import * as fc from 'fast-check';
import { vi, describe, it, expect, afterEach } from 'vitest';
import {
  createAgentStreamRecovery,
  replaceDoStream,
  withAgentStreamDeadlines,
  withAgentToolCallRecovery,
} from './agent-stream';
import { toSafeStreamErrorMessage as safeText } from '~/lib/.server/api/errors';

type Options = Parameters<FakeModel['doStream']>[0];
type Reply = Awaited<ReturnType<FakeModel['doStream']>>;
type Piece = Reply['stream'] extends ReadableStream<infer P> ? P : never;
type Callable = { doStream(options: Options): Promise<Reply> };
type Reason = 'stop' | 'tool-calls' | 'length';

const TOKENS = {
  inputTokens: { total: 9, noCache: 9, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 3, reasoning: 0, text: 3 },
};

const end = (unified: Reason = 'stop'): Piece => ({
  type: 'finish',
  finishReason: { unified, raw: unified },
  usage: TOKENS,
});

const words = (text: string, id = 'w'): Piece[] => [
  { type: 'text-start', id },
  { type: 'text-delta', id, delta: text },
  { type: 'text-end', id },
];

const invoke = (toolName: string, toolCallId: string, args: object = {}): Piece => ({
  type: 'tool-call',
  toolCallId,
  toolName,
  input: JSON.stringify(args),
});

const printed = (name: string, parameters: object = {}) => JSON.stringify({ name, parameters });

/** A provider reply holding `pieces` after stream-start; `open` keeps it from closing. */
function reply(pieces: Piece[], open = false): Reply {
  return {
    stream: new ReadableStream<Piece>({
      start(sink) {
        sink.enqueue({ warnings: [], type: 'stream-start' });
        pieces.forEach((piece) => sink.enqueue(piece));

        if (!open) {
          sink.close();
        }
      },
    }),
  };
}

/** A mock provider answering its k-th request with script[k]; the last entry keeps answering. */
function scripted(...script: Array<(options: Options) => Reply | Promise<Reply>>) {
  let served = 0;

  return new FakeModel({
    doStream: async (options) => {
      const answer = script[Math.min(served, script.length - 1)];
      served++;

      return answer(options);
    },
  });
}

const fnTool = (name: string) => ({ type: 'function' as const, name, inputSchema: { type: 'object' as const } });

function options(extra: Partial<Options> = {}): Options {
  return {
    prompt: [{ role: 'user', content: [{ type: 'text', text: 'Make a landing page.' }] }],
    tools: [fnTool('files_read'), fnTool('build_plan')],
    toolChoice: { type: 'required' as const },
    ...extra,
  } as Options;
}

const callable = (model: LanguageModel) => model as unknown as Callable;

async function collect(answer: Reply): Promise<Piece[]> {
  const out: Piece[] = [];

  for await (const piece of answer.stream) {
    out.push(piece as Piece);
  }

  return out;
}

const kinds = (pieces: Piece[]) => pieces.map((piece) => piece.type);
const toolCalls = (pieces: Piece[]) => pieces.filter((piece) => piece.type === 'tool-call');

const signalAt = (provider: FakeModel, index: number) => provider.doStreamCalls[index].abortSignal as AbortSignal;

/** Runs `options()` (plus `extra`) through the tool-call guard wrapper. */
async function recover(provider: FakeModel, extra: Partial<Options> = {}, retried = vi.fn()) {
  const pieces = await collect(await callable(withAgentToolCallRecovery(provider, retried)).doStream(options(extra)));
  return { pieces, retried };
}

async function uiOf<T extends ToolSet>(
  run: { stream: ReadableStream<TextStreamPart<T>> },
  onError: (error: unknown) => string = safeText,
) {
  const out = [];

  for await (const frame of toUIMessageStream({ stream: run.stream, onError })) {
    out.push(frame);
  }

  return out;
}

const anyObject = jsonSchema({ type: 'object', properties: {} });

/** Agent runs must answer with a tool call on every step, as in production. */
const MUST_CALL_TOOL = { toolChoice: 'required' } as const;

/** Strings-only object schema with every listed key required and nothing else allowed. */
const strictStrings = (...keys: string[]) =>
  jsonSchema({
    type: 'object',
    additionalProperties: false,
    required: keys,
    properties: Object.fromEntries(keys.map((key) => [key, { type: 'string' }])),
  });

const RECOVERED_MARK = { devr: { recoveredFromText: true } };

afterEach(() => {
  vi.useRealTimers();
});

describe('replaceDoStream', () => {
  class VendorModel {
    readonly #id = 'vendor-large';

    get modelId() {
      return this.#id;
    }

    get provider() {
      return 'vendor.chat';
    }

    describe() {
      return `${this.provider}/${this.modelId}`;
    }

    doStream() {
      return 'original';
    }
  }

  it('swaps only doStream and keeps class getters readable', () => {
    const swapped = replaceDoStream(new VendorModel(), { doStream: () => 'replacement' });

    expect(swapped.doStream()).toBe('replacement');
    expect(swapped.modelId).toBe('vendor-large');
    expect(swapped.provider).toBe('vendor.chat');
    expect(swapped.describe()).toBe('vendor.chat/vendor-large');
  });

  it('leaves the original object untouched', () => {
    const model = new VendorModel();

    replaceDoStream(model, { doStream: () => 'replacement' });

    expect(model.doStream()).toBe('original');
  });
});

describe('withAgentToolCallRecovery on its own', () => {
  it('reports what a discarded reply used, so it can be metered', async () => {
    const finish = (total: number) => ({
      type: 'finish',
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total, noCache: total - 40, cacheRead: 30, cacheWrite: 10 },
        outputTokens: { total: 7, text: 7, reasoning: 0 },
      },
    });
    const replies = [
      [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Words only' }, finish(100)],
      [{ type: 'tool-call', toolCallId: 'c', toolName: 'agent_plan', input: '{}' }, finish(200)],
    ];
    const provider = {
      specificationVersion: 'v4',
      provider: 'p',
      modelId: 'm',
      supportedUrls: {},
      doStream: async () => ({
        stream: new ReadableStream({
          start(out) {
            replies.shift()!.forEach((part) => out.enqueue(part));
            out.close();
          },
        }),
      }),
    } as unknown as FakeModel;

    const { retried } = await recover(provider);

    expect(retried).toHaveBeenCalledTimes(1);
    expect(retried).toHaveBeenCalledWith({
      inputTokens: 100,
      outputTokens: 7,
      inputTokenDetails: { noCacheTokens: 60, cacheReadTokens: 30, cacheWriteTokens: 10 },
    });
  });

  it('hands back a model named by id as it is', () => {
    expect(withAgentToolCallRecovery('vendor/some-model', () => undefined)).toBe('vendor/some-model');
  });

  it.each([
    { choice: undefined, label: 'no tool choice' },
    { choice: { type: 'auto' as const }, label: 'auto' },
    { choice: { type: 'none' as const }, label: 'none' },
  ])('does not interfere when the step is $label', async ({ choice }) => {
    const provider = scripted(() => reply([...words('Plain answer.'), end()]));
    const { pieces, retried } = await recover(provider, { toolChoice: choice });

    expect(kinds(pieces)).toEqual(['stream-start', 'text-start', 'text-delta', 'text-end', 'finish']);
    expect(provider.doStreamCalls.length).toBe(1);
    expect(retried).not.toHaveBeenCalled();
  });

  it('lets a real tool call through together with the words before it', async () => {
    const provider = scripted(() =>
      reply([...words('Let me look.'), invoke('files_read', 'native-1'), end('tool-calls')]),
    );

    const { pieces, retried } = await recover(provider);

    expect(kinds(pieces)).toEqual(['stream-start', 'text-start', 'text-delta', 'text-end', 'tool-call', 'finish']);
    expect(toolCalls(pieces)[0]).toMatchObject({ toolCallId: 'native-1' });
    expect(provider.doStreamCalls.length).toBe(1);
    expect(retried).not.toHaveBeenCalled();
  });

  const pageCall = printed('files_read', { path: 'app/page.tsx' });

  it.each([
    { shape: 'a bare object', text: pageCall },
    { shape: 'a one-item list', text: `[${pageCall}]` },
    { shape: 'a list inside a list', text: `[[${pageCall}]]` },
    { shape: 'four levels of brackets', text: `[[[[${pageCall}]]]]` },
    { shape: 'a ```json fence', text: `\`\`\`json\n${pageCall}\n\`\`\`` },
    { shape: 'an upper-case ```JSON fence', text: `\`\`\`JSON\n[${pageCall}]\n\`\`\`` },
    { shape: 'an unlabelled fence', text: `\`\`\`\n${pageCall}\n\`\`\`` },
    { shape: 'surrounding blank lines', text: `\n\n  ${pageCall}  \n` },
  ])('rebuilds a call written as $shape into a marked native call', async ({ text }) => {
    const { pieces, retried } = await recover(scripted(() => reply([...words(text), end()])));

    expect(kinds(pieces)).toEqual(['stream-start', 'tool-call', 'finish']);
    expect(pieces[1]).toEqual({
      type: 'tool-call',
      toolCallId: expect.any(String),
      toolName: 'files_read',
      input: JSON.stringify({ path: 'app/page.tsx' }),
      providerMetadata: RECOVERED_MARK,
    });
    expect(pieces[2]).toMatchObject({ type: 'finish', usage: TOKENS });
    expect(pieces[2]).toMatchObject({ finishReason: { unified: 'tool-calls', raw: 'recovered-tool-calls' } });
    expect(retried).not.toHaveBeenCalled();
  });

  it('recovers the same call however the printed JSON is split across deltas (property)', async () => {
    const text = printed('build_plan', { steps: ['scaffold', 'style'] });

    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(fc.integer({ min: 1, max: text.length - 1 }), { maxLength: 6 }), async (cuts) => {
        const bounds = [0, ...[...cuts].sort((a, b) => a - b), text.length];

        const deltas: Piece[] = bounds
          .slice(1)
          .map((stop, index) => ({ type: 'text-delta', id: 'w', delta: text.slice(bounds[index], stop) }));

        const { pieces } = await recover(
          scripted(() => reply([{ type: 'text-start', id: 'w' }, ...deltas, { type: 'text-end', id: 'w' }, end()])),
        );

        expect(toolCalls(pieces)).toEqual([
          expect.objectContaining({ toolName: 'build_plan', input: '{"steps":["scaffold","style"]}' }),
        ]);
      }),
      { numRuns: 30 },
    );
  });

  it('gives every recovered call its own id', async () => {
    const text = JSON.stringify([
      { name: 'files_read', parameters: { path: 'a.css' } },
      { name: 'build_plan', parameters: {} },
      { name: 'files_read', parameters: { path: 'b.css' } },
    ]);

    const { pieces } = await recover(scripted(() => reply([...words(text), end()])));
    const calls = toolCalls(pieces);

    expect(calls.map((call) => call.type === 'tool-call' && call.toolName)).toEqual([
      'files_read',
      'build_plan',
      'files_read',
    ]);
    expect(new Set(calls.map((call) => call.type === 'tool-call' && call.toolCallId)).size).toBe(3);
  });

  it('accepts as many as eight printed calls', async () => {
    const eight = JSON.stringify(Array.from({ length: 8 }, () => ({ name: 'build_plan', parameters: {} })));
    const { pieces, retried } = await recover(scripted(() => reply([...words(eight), end()])));

    expect(toolCalls(pieces)).toHaveLength(8);
    expect(retried).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'a tool that is not offered', text: printed('project_wipe_disk') },
    { label: 'an extra key next to name and parameters', text: '{"name":"build_plan","parameters":{},"note":"x"}' },
    { label: 'a sentence before the JSON', text: `Sure! ${printed('build_plan')}` },
    { label: 'a sentence after the JSON', text: `${printed('build_plan')} Done.` },
    { label: 'parameters given as a list', text: '{"name":"build_plan","parameters":[1]}' },
    { label: 'null parameters', text: '{"name":"build_plan","parameters":null}' },
    { label: 'parameters left out', text: '{"name":"build_plan"}' },
    { label: 'a numeric name', text: '{"name":42,"parameters":{}}' },
    { label: 'a list with one bad item', text: `[${printed('build_plan')}, 17]` },
    { label: 'an empty list', text: '[]' },
    {
      label: 'nine calls',
      text: JSON.stringify(Array.from({ length: 9 }, () => ({ name: 'build_plan', parameters: {} }))),
    },
    { label: 'five levels of brackets', text: `[[[[[${printed('build_plan')}]]]]]` },
    { label: 'JSON that never closes', text: '{"name":"build_plan","parameters":{"a":' },
  ])('refuses to build a call from $label and asks the model again', async ({ text }) => {
    const provider = scripted(
      () => reply([...words(text), end()]),
      () => reply([invoke('build_plan', 'from-retry'), end('tool-calls')]),
    );

    const { pieces, retried } = await recover(provider);

    expect(retried).toHaveBeenCalledTimes(1);
    expect(provider.doStreamCalls.length).toBe(2);
    expect(toolCalls(pieces)).toEqual([expect.objectContaining({ toolCallId: 'from-retry' })]);
    expect(kinds(pieces)).not.toContain('text-delta');
  });

  it('does not rebuild a printed call to a provider-defined tool', async () => {
    const provider = scripted(() => reply([...words(printed('research_search')), end()]));

    const { retried } = await recover(provider, {
      tools: [
        { type: 'provider', id: 'vendor.research_search', name: 'research_search', args: {} },
      ] as Options['tools'],
    });

    expect(retried).toHaveBeenCalledTimes(1);
    expect(provider.doStreamCalls.length).toBe(2);
  });

  describe('with one specific tool required', () => {
    const onlyPlan = { type: 'tool' as const, toolName: 'build_plan' };

    it('treats a real call to another tool as no call and retries', async () => {
      const provider = scripted(
        () => reply([invoke('files_read', 'off-target'), end('tool-calls')]),
        () => reply([invoke('build_plan', 'on-target'), end('tool-calls')]),
      );

      const { pieces, retried } = await recover(provider, { toolChoice: onlyPlan });

      expect(retried).toHaveBeenCalledTimes(1);
      expect(toolCalls(pieces).map((call) => call.type === 'tool-call' && call.toolCallId)).toEqual(['on-target']);
    });

    it('rebuilds a printed list when the required tool is in it', async () => {
      const text = JSON.stringify([
        { name: 'files_read', parameters: {} },
        { name: 'build_plan', parameters: {} },
      ]);
      const { pieces, retried } = await recover(
        scripted(() => reply([...words(text), end()])),
        {
          toolChoice: onlyPlan,
        },
      );

      expect(retried).not.toHaveBeenCalled();
      expect(toolCalls(pieces)).toHaveLength(2);
    });

    it('retries when the printed calls leave the required tool out', async () => {
      const provider = scripted(
        () => reply([...words(printed('files_read')), end()]),
        () => reply([invoke('build_plan', 'plan'), end('tool-calls')]),
      );

      const { retried } = await recover(provider, { toolChoice: onlyPlan });

      expect(retried).toHaveBeenCalledTimes(1);
    });

    it('names the tool in the correction it sends', async () => {
      const provider = scripted(
        () => reply([...words('I would plan first.'), end()]),
        () => reply([invoke('build_plan', 'plan'), end('tool-calls')]),
      );

      await recover(provider, { toolChoice: onlyPlan });

      expect(String(provider.doStreamCalls[1].prompt[0].content)).toContain('Call build_plan.');
    });
  });

  it('adds a system message carrying the correction when the prompt had none', async () => {
    const provider = scripted(
      () => reply([...words('Okay, building it now.'), end()]),
      () => reply([invoke('build_plan', 'plan'), end('tool-calls')]),
    );

    await recover(provider);

    const [before, after] = provider.doStreamCalls;
    const correction = String(after.prompt[0].content);

    expect(after.prompt[0].role).toBe('system');
    expect(correction.startsWith('Your last reply had to be a tool call and was not. Call an available tool.')).toBe(
      true,
    );
    expect(correction).toContain('{"name":"<tool name>","parameters":{...}}');
    expect(correction).toContain('Devr can validate and recover that call.');
    expect(after.prompt.slice(1)).toEqual(before.prompt);
    expect(after.toolChoice).toEqual(before.toolChoice);
  });

  it('appends to an existing system message and explains a reply cut off by the length limit', async () => {
    const provider = scripted(
      () => reply([...words('{"name":"build_plan","parame'), end('length')]),
      () => reply([invoke('build_plan', 'plan'), end('tool-calls')]),
    );
    const prompt = [
      { role: 'system', content: 'Build carefully.' },
      { role: 'user', content: [{ type: 'text', text: 'Make a landing page.' }] },
    ] as Options['prompt'];

    await recover(provider, { prompt });

    const resent = provider.doStreamCalls[1].prompt;
    const system = String(resent[0].content);

    expect(resent.length).toBe(2);
    expect(system.split('\n\n')[0]).toBe('Build carefully.');
    expect(system).toContain('cut off in the middle of a tool call');
    expect(system).toContain('Ten lines of code');
    expect(resent[1]).toEqual(prompt[1]);
  });

  it('asks only once more, then passes the second reply on untouched', async () => {
    const provider = scripted(() => reply([...words('More talking.'), end()]));
    const { pieces, retried } = await recover(provider);

    expect(retried).toHaveBeenCalledTimes(1);
    expect(provider.doStreamCalls.length).toBe(2);
    expect(kinds(pieces)).toEqual(['stream-start', 'text-start', 'text-delta', 'text-end', 'finish']);
  });

  it('passes on a reply that carried an error instead of retrying it', async () => {
    const overloaded = new Error('upstream overloaded');
    const provider = scripted(() => reply([...words('Half'), { type: 'error', error: overloaded }, end()]));
    const { pieces, retried } = await recover(provider);

    expect(retried).not.toHaveBeenCalled();
    expect(provider.doStreamCalls.length).toBe(1);
    expect(pieces.filter((piece) => piece.type === 'error')).toEqual([{ type: 'error', error: overloaded }]);
  });

  it('ends with an error part when the provider stream itself breaks', async () => {
    const reset = new Error('ECONNRESET');

    const provider = scripted(() => ({
      stream: new ReadableStream<Piece>({
        start(sink) {
          sink.enqueue({ warnings: [], type: 'stream-start' });
          sink.error(reset);
        },
      }),
    }));

    const { pieces } = await recover(provider);

    expect(pieces[pieces.length - 1]).toEqual({ type: 'error', error: reset });
  });

  it('aborts the provider request, but not the caller, when the reader cancels', async () => {
    const provider = scripted(() => reply([], true));
    const caller = new AbortController();

    const answer = await callable(withAgentToolCallRecovery(provider, vi.fn())).doStream(
      options({ abortSignal: caller.signal }),
    );

    expect(signalAt(provider, 0).aborted).toBe(false);

    await answer.stream.cancel('stop pressed');

    expect(signalAt(provider, 0).aborted).toBe(true);
    expect(signalAt(provider, 0).reason).toBe('stop pressed');
    expect(caller.signal.aborted).toBe(false);
  });
});

describe('withAgentStreamDeadlines on its own', () => {
  const tight = { firstMs: 40, idleMs: 25, attemptMs: 160 };

  /** A provider whose single reply stays open; `say` pushes a piece into it. */
  function liveProvider() {
    let sink: ReadableStreamDefaultController<Piece> | undefined;
    let halted = false;

    const provider = new FakeModel({
      doStream: async () => ({
        stream: new ReadableStream<Piece>({
          start(controller) {
            sink = controller;
            controller.enqueue({ warnings: [], type: 'stream-start' });
          },
          cancel() {
            halted = true;
          },
        }),
      }),
    });

    return {
      provider,
      say: (piece: Piece) => !halted && sink?.enqueue(piece),
      wasStopped: () => halted,
    };
  }

  const isTimeout = (piece: Piece | undefined) =>
    piece?.type === 'error' && (piece.error as { name?: string }).name === 'TimeoutError';

  it('hands back a model named by id as it is', () => {
    expect(withAgentStreamDeadlines('vendor/some-model')).toBe('vendor/some-model');
  });

  it('forwards a quick reply, drops whatever follows finish and clears its timers', async () => {
    vi.useFakeTimers();

    const provider = scripted(() =>
      reply([...words('All done.'), end(), { type: 'error', error: new Error('transport closed late') }]),
    );

    const pieces = await collect(await callable(withAgentStreamDeadlines(provider, tight)).doStream(options()));

    expect(kinds(pieces)).toEqual(['stream-start', 'text-start', 'text-delta', 'text-end', 'finish']);
    expect(vi.getTimerCount()).toStrictEqual(0);
  });

  it('closes without an error when the provider stops before a finish part', async () => {
    vi.useFakeTimers();

    const pieces = await collect(
      await callable(
        withAgentStreamDeadlines(
          scripted(() => reply(words('unfinished'))),
          tight,
        ),
      ).doStream(options()),
    );

    expect(pieces[pieces.length - 1].type).toBe('text-end');
    expect(kinds(pieces)).not.toContain('error');
    expect(vi.getTimerCount()).toStrictEqual(0);
  });

  it('cuts off a reply that produces nothing before the first-content limit', async () => {
    vi.useFakeTimers();

    const provider = scripted(() => reply([], true));
    const reading = collect(await callable(withAgentStreamDeadlines(provider, tight)).doStream(options()));

    await vi.advanceTimersByTimeAsync(tight.firstMs - 1);
    expect(signalAt(provider, 0).aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);

    const pieces = await reading;

    expect(isTimeout(pieces[pieces.length - 1])).toBe(true);
    expect(signalAt(provider, 0).aborted).toBe(true);
    expect(vi.getTimerCount()).toStrictEqual(0);
  });

  it('does not count structural parts such as text-start as progress', async () => {
    vi.useFakeTimers();

    const live = liveProvider();
    const reading = collect(await callable(withAgentStreamDeadlines(live.provider, tight)).doStream(options()));

    for (let tick = 0; tick < 4; tick++) {
      live.say({ type: 'text-start', id: `s${tick}` });
      await vi.advanceTimersByTimeAsync(10);
    }

    const pieces = await reading;

    expect(isTimeout(pieces[pieces.length - 1])).toBe(true);
  });

  it('cuts off a reply that goes quiet for the idle limit after content', async () => {
    vi.useFakeTimers();

    const live = liveProvider();
    const reading = collect(await callable(withAgentStreamDeadlines(live.provider, tight)).doStream(options()));

    live.say({ type: 'text-delta', id: 't', delta: 'first words' });
    await vi.advanceTimersByTimeAsync(tight.idleMs - 1);
    expect(signalAt(live.provider, 0).aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);

    const pieces = await reading;

    expect(pieces.some((piece) => piece.type === 'text-delta')).toBe(true);
    expect(isTimeout(pieces[pieces.length - 1])).toBe(true);
  });

  it('keeps a steady reply going but still ends it at the whole-attempt limit', async () => {
    vi.useFakeTimers();

    const live = liveProvider();
    const reading = collect(await callable(withAgentStreamDeadlines(live.provider, tight)).doStream(options()));

    // Every 15ms is inside the 25ms idle limit; by 60ms the 40ms first-content limit has passed.
    for (let at = 0; at < 150; at += 15) {
      live.say({ type: 'reasoning-delta', id: 'r', delta: `thought ${at}` });
      await vi.advanceTimersByTimeAsync(15);
    }

    expect(signalAt(live.provider, 0).aborted).toBe(false);

    for (let at = 150; at <= tight.attemptMs; at += 15) {
      live.say({ type: 'text-delta', id: 't', delta: 'x' });
      await vi.advanceTimersByTimeAsync(15);
    }

    const pieces = await reading;

    expect(pieces.filter((piece) => piece.type === 'reasoning-delta').length).toBe(10);
    expect(isTimeout(pieces[pieces.length - 1])).toBe(true);
    expect(live.wasStopped()).toBe(true);
  });

  it('times out a request the provider never answers and gives the next attempt a fresh signal', async () => {
    vi.useFakeTimers();

    const provider = new FakeModel({
      doStream: ({ abortSignal }) =>
        new Promise<never>((_resolve, reject) => {
          abortSignal?.addEventListener('abort', () => reject(abortSignal.reason));
        }),
    });

    const model = callable(withAgentStreamDeadlines(provider, tight));

    const pending = model.doStream(options());
    await vi.advanceTimersByTimeAsync(tight.firstMs);

    const pieces = await collect(await pending);

    expect(pieces.length).toBe(1);
    expect(isTimeout(pieces[0])).toBe(true);

    void model.doStream(options());

    expect(signalAt(provider, 1)).not.toBe(signalAt(provider, 0));
    expect(signalAt(provider, 1).aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(tight.firstMs);
  });

  it('turns an immediate provider rejection into one error part', async () => {
    const refused = new Error('ECONNREFUSED');
    const provider = new FakeModel({ doStream: () => Promise.reject(refused) });

    expect(await collect(await callable(withAgentStreamDeadlines(provider, tight)).doStream(options()))).toEqual([
      { type: 'error', error: refused },
    ]);
  });

  it("ends straight away when the caller's signal aborts mid-reply", async () => {
    const provider = scripted(() => reply([], true));
    const caller = new AbortController();

    const reading = collect(
      await callable(withAgentStreamDeadlines(provider, tight)).doStream(options({ abortSignal: caller.signal })),
    );

    caller.abort('tab closed');

    expect(await reading).toContainEqual({ type: 'error', error: 'tab closed' });
    expect(signalAt(provider, 0).aborted).toBe(true);
  });

  it('reports a caller signal that was already aborted before the call', async () => {
    const provider = scripted(() => reply([], true));
    const caller = new AbortController();
    caller.abort('gone already');

    const pieces = await collect(
      await callable(withAgentStreamDeadlines(provider, tight)).doStream(options({ abortSignal: caller.signal })),
    );

    expect(pieces).toEqual([{ type: 'error', error: 'gone already' }]);
  });

  it('aborts the attempt with the reason the reader cancelled for', async () => {
    const provider = scripted(() => reply([], true));
    const answer = await callable(withAgentStreamDeadlines(provider, tight)).doStream(options());

    await answer.stream.cancel('not needed any more');

    expect(signalAt(provider, 0).reason).toBe('not needed any more');
  });
});

describe('createAgentStreamRecovery', () => {
  const violation = (finishReason: 'stop' | 'length') =>
    new ToolChoiceViolationError({
      toolChoice: { type: 'required' as const },
      finishReason,
      provider: 'fake',
      modelId: 'fake-1',
      content: [],
    } as unknown as ConstructorParameters<typeof ToolChoiceViolationError>[0]);

  const withStatus = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode });

  /** Feeds `errors` to a fresh guard; returns each answer and the retry log. */
  function feed(...errors: unknown[]) {
    const retries: string[] = [];
    const guard = createAgentStreamRecovery((reason) => retries.push(reason));
    const answers = errors.map((error) => guard.onError({ error } as never));

    return { answers, retries, guard };
  }

  it('retries a worded reply to a required tool call, once', () => {
    const { answers, retries } = feed(violation('stop'), violation('stop'));

    expect(answers).toEqual([{ retry: true }, undefined]);
    expect(retries).toEqual(['tool-call']);
  });

  it('does not retry a tool call that ran into the output limit', () => {
    const { answers, retries } = feed(violation('length'));

    expect(answers).toEqual([undefined]);
    expect(retries).toEqual([]);
  });

  it.each([
    { label: 'a TimeoutError', error: new DOMException('Agent model response timed out.', 'TimeoutError') },
    { label: 'a connection message', error: new Error('socket: connection closed') },
    { label: 'fetch failed', error: new TypeError('fetch failed') },
    { label: 'a network message', error: new Error('NETWORK is down') },
    { label: '"timed out" wording', error: new Error('upstream timed out') },
    { label: '"timeout" wording', error: new Error('gateway timeout') },
    { label: 'HTTP 500', error: withStatus('internal', 500) },
    { label: 'HTTP 503', error: withStatus('unavailable', 503) },
  ])('retries the provider once after $label', ({ error }) => {
    const { answers, retries } = feed(error, error);

    expect(answers).toEqual([{ retry: true }, undefined]);
    expect(retries).toEqual(['provider']);
  });

  it.each([
    { label: 'an AbortError', error: new DOMException('aborted by user', 'AbortError') },
    { label: 'HTTP 401 even with network wording', error: withStatus('network credentials rejected', 401) },
    { label: 'HTTP 429 even with timeout wording', error: withStatus('timeout: slow down', 429) },
    { label: 'HTTP 404', error: withStatus('no such model', 404) },
    { label: 'an ordinary error', error: new Error('schema mismatch') },
    { label: 'a plain string', error: 'it broke' },
    { label: 'null', error: null },
  ])('does not retry $label', ({ error }) => {
    const { answers, retries } = feed(error);

    expect(answers).toEqual([undefined]);
    expect(retries).toEqual([]);
  });

  it('allows a single retry across different kinds of failure', () => {
    const { answers, retries } = feed(new TypeError('fetch failed'), violation('stop'), withStatus('x', 502));

    expect(answers).toEqual([{ retry: true }, undefined, undefined]);
    expect(retries).toEqual(['provider']);
  });

  it('still has its retry after a failure that was not worth retrying', () => {
    const { answers, retries } = feed(new Error('schema mismatch'), withStatus('bad gateway', 502));

    expect(answers).toEqual([undefined, { retry: true }]);
    expect(retries).toEqual(['provider']);
  });

  it('reports the first failure since the last good step', () => {
    const earliest = new Error('upstream timed out');
    const fallback = new Error('final');
    const { guard } = feed(earliest, new Error('later'));

    expect(guard.getError(fallback)).toBe(earliest);

    guard.stepSucceeded();

    expect(guard.getError(fallback)).toBe(fallback);
  });

  it('reports the given error when nothing has failed yet, and remembers unretried failures too', () => {
    const guard = createAgentStreamRecovery(() => undefined);
    const given = new Error('given');
    const refused = withStatus('forbidden', 403);

    expect(guard.getError(given)).toBe(given);

    guard.onError({ error: refused } as never);

    expect(guard.getError(given)).toBe(refused);
  });
});

describe('the wrappers inside streamText', () => {
  it.each([15, 60, 200])(
    'retries a silent provider once and then says it stopped responding (limit %ims)',
    async (limit) => {
      vi.useFakeTimers();

      const provider = scripted(() => reply([], true));
      const retries: string[] = [];
      const guard = createAgentStreamRecovery((reason) => retries.push(reason));

      const run = await streamText({
        model: withAgentStreamDeadlines(provider, { firstMs: limit, idleMs: limit, attemptMs: limit * 5 }),
        prompt: 'Carry on.',
        ...MUST_CALL_TOOL,
        tools: { workspace_list_paths: { inputSchema: anyObject } },
        streamRetries: 0,
        onError: guard.onError,
      });

      const reading = uiOf(run, (error) => safeText(guard.getError(error)));
      await vi.advanceTimersByTimeAsync(limit * 2 + 1);

      const frames = await reading;
      const failures = frames.filter((frame) => frame.type === 'error');

      expect(provider.doStreamCalls.length).toBe(2);
      expect(retries).toEqual(['provider']);
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({ errorText: expect.stringContaining('went quiet') });
      expect(JSON.stringify(frames)).not.toContain('required tool call');
    },
  );

  it('retries a first request that never gets an answer, using a fresh signal', async () => {
    vi.useFakeTimers();

    const seen: AbortSignal[] = [];

    const provider = new FakeModel({
      doStream: async ({ abortSignal }) => {
        seen.push(abortSignal as AbortSignal);

        if (seen.length > 1) {
          return reply([...words('Resumed.'), end()]);
        }

        return new Promise<never>((_resolve, reject) => {
          abortSignal?.addEventListener('abort', () => reject(abortSignal.reason), { once: true });
        });
      },
    });

    const retried = vi.fn();

    const run = await streamText({
      model: withAgentStreamDeadlines(provider, { firstMs: 30, idleMs: 30, attemptMs: 120 }),
      prompt: 'Carry on.',
      streamRetries: 0,
      onError: createAgentStreamRecovery(retried).onError,
    });

    const reading = uiOf(run);
    await vi.advanceTimersByTimeAsync(31);

    const frames = await reading;

    expect(seen.map((signal) => signal.aborted)).toEqual([true, false]);
    expect(retried).toHaveBeenCalledTimes(1);
    expect(frames).toContainEqual(expect.objectContaining({ type: 'text-delta', delta: 'Resumed.' }));
    expect(vi.getTimerCount()).toStrictEqual(0);
  });

  it('with default limits waits the full two minutes of silence, then retries only the stalled step', async () => {
    vi.useFakeTimers();

    const plan = vi.fn(async () => ({ saved: true }));

    const provider = scripted(
      () => reply([invoke('build_plan', 'p1'), end('tool-calls')]),
      () =>
        reply(
          [
            { type: 'reasoning-start', id: 'r' },
            { type: 'reasoning-delta', id: 'r', delta: 'Now the dependencies.' },
          ],
          true,
        ),
      () => reply([invoke('shell_run', 'cmd-1', { command: 'npm i', purpose: 'deps' }), end('tool-calls')]),
    );

    const retried = vi.fn();
    const guard = createAgentStreamRecovery(retried);

    const run = await streamText({
      model: withAgentStreamDeadlines(provider),
      prompt: 'Make a landing page.',
      ...MUST_CALL_TOOL,
      tools: {
        build_plan: tool({ inputSchema: anyObject, execute: plan }),
        shell_run: {
          inputSchema: strictStrings('command', 'purpose'),
        },
      },
      streamRetries: 0,
      onError: guard.onError,
      stopWhen: isStepCount(6),
    });

    const reading = uiOf(run, (error) => safeText(guard.getError(error)));

    await vi.advanceTimersByTimeAsync(119_000);
    expect(provider.doStreamCalls.length).toBe(2);
    expect(retried).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_500);

    const frames = await reading;

    expect(retried).toHaveBeenCalledTimes(1);
    expect(plan).toHaveBeenCalledTimes(1);
    expect(provider.doStreamCalls.length).toBe(3);
    expect(provider.doStreamCalls[2].prompt).toEqual(provider.doStreamCalls[1].prompt);
    expect(frames.filter((frame) => frame.type === 'error')).toEqual([]);
    expect(frames).toContainEqual(
      expect.objectContaining({ type: 'tool-input-available', toolCallId: 'cmd-1', toolName: 'shell_run' }),
    );
  });

  it('forgets the tool call of a failed attempt so its effect happens once', async () => {
    const save = vi.fn(async () => ({ ok: true }));

    const provider = scripted(
      () => reply([invoke('files_write', 'dropped'), { type: 'error', error: new Error('connection lost') }]),
      () => reply([invoke('files_write', 'kept'), end('tool-calls')]),
    );

    const run = await streamText({
      model: withAgentStreamDeadlines(provider),
      prompt: 'Save the page.',
      tools: { files_write: tool({ inputSchema: anyObject, execute: save }) },
      streamRetries: 0,
      onError: createAgentStreamRecovery(() => undefined).onError,
    });

    const frames = await uiOf(run);

    expect(save).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(frames)).not.toContain('"dropped"');
    expect(frames).toContainEqual(expect.objectContaining({ type: 'tool-output-available', toolCallId: 'kept' }));
  });

  it('does not replay a completed step when its connection breaks after finish', async () => {
    const save = vi.fn(async () => ({ ok: true }));

    const provider = scripted(() =>
      reply([invoke('files_write', 'single'), end('tool-calls'), { type: 'error', error: new Error('network') }]),
    );

    const retried = vi.fn();

    const run = await streamText({
      model: withAgentStreamDeadlines(provider),
      prompt: 'Save the page.',
      tools: { files_write: tool({ inputSchema: anyObject, execute: save }) },
      streamRetries: 0,
      onError: createAgentStreamRecovery(retried).onError,
    });

    const frames = await uiOf(run);

    expect(provider.doStreamCalls.length).toBe(1);
    expect(retried).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
    expect(frames.map((frame) => frame.type)).not.toContain('error');
  });

  const readPage = printed('files_read', { path: 'app/page.tsx' });

  it.each([
    { form: 'a bare object', text: readPage },
    { form: 'a doubly nested list', text: `[[${readPage}]]` },
    { form: 'a fenced list', text: `\`\`\`json\n[${readPage}]\n\`\`\`` },
  ])('validates and executes a printed call exactly once ($form)', async ({ text }) => {
    const read = vi.fn(async () => ({ content: 'export default function Page() {}' }));
    const provider = scripted(() => reply([...words(text), end()]));

    const run = await streamText({
      model: withAgentToolCallRecovery(withAgentStreamDeadlines(provider), () => undefined),
      prompt: 'Open the page.',
      ...MUST_CALL_TOOL,
      tools: {
        files_read: tool({
          inputSchema: strictStrings('path'),
          execute: read,
        }),
      },
      streamRetries: 0,
    });

    const types = (await uiOf(run)).map((frame) => frame.type);

    expect(provider.doStreamCalls.length).toBe(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]).toEqual([
      { path: 'app/page.tsx' },
      expect.objectContaining({ toolCallId: expect.stringMatching(/./) }),
    ]);
    expect(types).not.toContain('text-delta');
    expect(types).not.toContain('error');
  });

  it.each([
    { what: 'an unknown tool', text: printed('project_format_disk') },
    { what: 'an example in prose', text: `Like this: ${readPage}` },
    { what: 'an extra field', text: '{"name":"files_read","parameters":{},"because":"why not"}' },
  ])('never executes anything for $what and ends in an error', async ({ text }) => {
    const read = vi.fn();
    const provider = scripted(() => reply([...words(text), end()]));

    const run = await streamText({
      model: withAgentToolCallRecovery(withAgentStreamDeadlines(provider), () => undefined),
      prompt: 'Open the page.',
      ...MUST_CALL_TOOL,
      tools: { files_read: tool({ inputSchema: anyObject, execute: read }) },
      streamRetries: 0,
    });

    const types = (await uiOf(run)).map((frame) => frame.type);

    expect(read).not.toHaveBeenCalled();
    expect(types).toContain('error');
  });

  it.each([
    { second: 'native', first: 'stop' },
    { second: 'printed', first: 'stop' },
    { second: 'native', first: 'length' },
  ] as const)(
    'after a $first reply with no call, executes the $second call from the retry once',
    async ({ first, second }) => {
      const plan = vi.fn(async () => ({ saved: true }));

      const provider = scripted(
        () => (first === 'length' ? reply([end('length')]) : reply([...words('[{"name":"build_plan"}]'), end()])),
        () =>
          second === 'native'
            ? reply([invoke('build_plan', 'plan-2'), end('tool-calls')])
            : reply([...words(printed('build_plan')), end()]),
      );

      const reasonLog: string[] = [];
      const guard = createAgentStreamRecovery((reason) => reasonLog.push(reason));

      const run = await streamText({
        model: withAgentToolCallRecovery(withAgentStreamDeadlines(provider), () => reasonLog.push('tool-call')),
        prompt: 'Make a landing page.',
        ...MUST_CALL_TOOL,
        tools: { build_plan: tool({ inputSchema: anyObject, execute: plan }) },
        streamRetries: 0,
        onError: guard.onError,
      });

      const frames = await uiOf(run);

      expect(reasonLog).toEqual(['tool-call']);
      expect(provider.doStreamCalls.length).toBe(2);
      expect(plan).toHaveBeenCalledTimes(1);
      expect(frames.some((frame) => frame.type === 'tool-output-available')).toBe(true);
      expect(frames.some((frame) => frame.type === 'error')).toBe(false);

      const correction = String(provider.doStreamCalls[1].prompt[0].content);

      expect(correction.includes('cut off in the middle')).toBe(first === 'length');
    },
  );

  it('stops after one retry without a call and never executes the printed text', async () => {
    const plan = vi.fn();
    const provider = scripted(() => reply([...words('[{"name":"build_plan"}]'), end()]));
    const retried = vi.fn();

    const run = await streamText({
      model: withAgentToolCallRecovery(withAgentStreamDeadlines(provider), retried),
      prompt: 'Make a landing page.',
      ...MUST_CALL_TOOL,
      tools: { build_plan: tool({ inputSchema: anyObject, execute: plan }) },
      streamRetries: 0,
      onError: createAgentStreamRecovery(() => undefined).onError,
    });

    const frames = await uiOf(run);
    const failure = frames.find((frame) => frame.type === 'error');

    expect(retried).toHaveBeenCalledTimes(1);
    expect(provider.doStreamCalls.length).toBe(2);
    expect(plan).not.toHaveBeenCalled();
    expect(failure).toMatchObject({ errorText: expect.stringContaining('answered with text') });
  });
});
