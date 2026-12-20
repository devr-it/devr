import * as anthropicSdk from '@ai-sdk/anthropic';
import * as openaiSdk from '@ai-sdk/openai';
import * as openrouterSdk from '@openrouter/ai-sdk-provider';
import * as aiSdk from 'ai';
import * as fc from 'fast-check';
import { it, vi, expect, describe, afterEach } from 'vitest';
import * as cache from './prompt-cache';
import * as llmStream from '~/lib/.server/llm/orchestration/stream-text';
import { CONNECTORS as connectorTable } from '~/lib/.server/models';

/*
 * Pure helpers first, then the real request bodies the provider adapters put
 * on the wire (captured by a stand-in fetch; no network) to see where cache
 * breakpoints land and that the changing date stays after all of them.
 */

const CORE = 'CORE-INSTRUCTIONS-v1';
const LIBRARY = 'SHARED-LIBRARY-AND-PROJECT-NOTES';
const CLOCK = '<today>It is Thursday 3 June 2027, around 08:40 (UTC).</today>';
const EPHEMERAL = { type: 'ephemeral' };

const resetSpies = () => void vi.restoreAllMocks();

afterEach(resetSpies);

const marked = (items: readonly unknown[]) => items.map((item) => cache.hasMarker(item as never));
const say = (role: 'user' | 'assistant', content: string) => ({ role, content }) as aiSdk.ModelMessage;

describe('cacheStrategy / usesBreakpoints', () => {
  it.each([
    ['Anthropic', 'claude-sonnet-4', 'anthropic'],
    ['OpenRouter', 'anthropic/claude-haiku', 'openrouter-claude'],
    ['OpenRouter', 'mistral/large', 'automatic'],
    ['OpenAI', 'gpt-4.1', 'openai'],
    ['Ollama', 'llama3', 'none'],
  ])('maps %s + %s to %s', (service, modelId, expected) => {
    expect(cache.cacheStrategy(service, modelId)).toBe(expected);
  });

  it('only uses explicit breakpoints for Claude routes', () => {
    const strategies: cache.CacheStrategy[] = ['anthropic', 'openrouter-claude', 'openai', 'automatic', 'none'];
    expect(strategies.filter(cache.usesBreakpoints)).toEqual(['anthropic', 'openrouter-claude']);
  });
});

describe('buildInstructions', () => {
  it('marks the core and library blocks for Anthropic and leaves the clock block last and unmarked', () => {
    const blocks = cache.buildInstructions({ stable: CORE, context: LIBRARY, volatile: CLOCK }, 'anthropic');

    expect(blocks.map((b) => b.content)).toEqual([CORE, LIBRARY, CLOCK]);
    expect(marked(blocks)).toEqual([true, true, false]);
    expect(blocks[1].providerOptions).toEqual({ anthropic: { cacheControl: EPHEMERAL } });
  });

  it('uses the openrouter option key for Claude via OpenRouter', () => {
    const blocks = cache.buildInstructions({ stable: CORE, volatile: CLOCK }, 'openrouter-claude');

    expect(blocks[0].providerOptions).toEqual({ openrouter: { cacheControl: EPHEMERAL } });
    expect(blocks[1].providerOptions).toBe(undefined);
  });

  it('emits unmarked blocks in the same order for automatic or uncached services', () => {
    for (const strategy of ['openai', 'automatic', 'none'] as const) {
      const blocks = cache.buildInstructions({ stable: CORE, context: LIBRARY, volatile: CLOCK }, strategy);

      expect(blocks.map((b) => b.content)).toEqual([CORE, LIBRARY, CLOCK]);
      expect(blocks.every((b) => b.providerOptions === undefined)).toBe(true);
    }
  });

  it('drops sections that are empty or whitespace', () => {
    const blocks = cache.buildInstructions({ stable: '  ', context: '\n', volatile: CLOCK }, 'anthropic');
    expect(blocks.map((b) => b.content)).toEqual([CLOCK]);
  });
});

describe('message breakpoints', () => {
  const dialogue = [say('user', 'make a timer'), say('assistant', 'done'), say('user', 'add sounds')];

  it('finds the end of history just before the newest user turn', () => {
    expect(cache.historyEnd(dialogue)).toBe(1);
    expect(cache.historyEnd([say('assistant', 'hi')])).toBe(-1);
    expect(cache.historyEnd([say('user', 'solo')])).toBe(-1);
  });

  it('marks the history end and the newest message only', () => {
    expect(marked(cache.markMessages(dialogue, 'openrouter-claude'))).toEqual([false, true, true]);
  });

  it('keeps exactly two message markers as agent steps accumulate', () => {
    const anchor = cache.historyEnd(dialogue);

    let current = cache.markMessages(dialogue, 'anthropic');

    for (let round = 1; round <= 5; round++) {
      const extra = [say('assistant', `round ${round}`), say('user', `result ${round}`)];
      current = cache.markMessages([...current, ...extra], 'anthropic', anchor);

      expect(marked(current).filter(Boolean)).toHaveLength(2);
      expect(cache.hasMarker(current[anchor] as never)).toBe(true);
      expect(cache.hasMarker(current.at(-1) as never)).toBe(true);
    }
  });

  it('removes a stale marker but keeps unrelated provider options', () => {
    const decorated = {
      ...say('user', 'old'),
      providerOptions: { anthropic: { cacheControl: EPHEMERAL, other: 1 }, extra: { keep: true } },
    } as aiSdk.ModelMessage;

    const onlyMarker = { ...say('user', 'older'), providerOptions: { anthropic: { cacheControl: EPHEMERAL } } };

    const out = cache.markMessages(
      [onlyMarker as aiSdk.ModelMessage, decorated, say('assistant', 'a'), say('user', 'b')],
      'anthropic',
    );

    expect(out[0].providerOptions).toBe(undefined);
    expect(out[1].providerOptions).toEqual({ anthropic: { other: 1 }, extra: { keep: true } });
    expect(marked(out)).toEqual([false, false, true, true]);
  });

  it('moves the marker off earlier tool results in OpenRouter requests', () => {
    const toolTurn = (...ids: string[]) =>
      ({
        role: 'tool',
        content: ids.map((toolCallId) => ({
          type: 'tool-result',
          toolCallId,
          toolName: 'bb_head',
          output: { type: 'text', value: toolCallId },
        })),
      }) as aiSdk.ModelMessage;

    const first = cache.markMessages([...dialogue, toolTurn('a', 'b')], 'openrouter-claude', 1);
    expect(marked(first[3].content as unknown[])).toEqual([false, true]);

    const second = cache.markMessages([...first, toolTurn('c')], 'openrouter-claude', 1);
    expect(marked(second[3].content as unknown[])).toEqual([false, false]);
    expect(marked(second[4].content as unknown[])).toEqual([true]);
  });

  it('returns the very same array when the strategy has no breakpoints or there are no messages', () => {
    expect(cache.markMessages(dialogue, 'automatic')).toBe(dialogue);

    const empty: aiSdk.ModelMessage[] = [];
    expect(cache.markMessages(empty, 'anthropic')).toBe(empty);
  });
});

describe('tool order, cache keys and option merging', () => {
  it('orders tools alphabetically and passes undefined through', () => {
    expect(Object.keys(cache.sortTools({ omega: 0, beta: 0, kappa: 0 }) ?? {})).toEqual(['beta', 'kappa', 'omega']);
    expect(cache.sortTools(undefined)).toBe(undefined);
  });

  it('derives the OpenAI cache key from the stable prefix and scope only', () => {
    const key = (prefix: string, scope = 'chat') => cache.cacheProviderOptions('openai', prefix, scope);

    expect(key(CORE)).toEqual(key(CORE));
    expect(key(CORE)).not.toEqual(key(`${CORE}.`));
    expect(key(CORE)?.openai.promptCacheKey).toMatch(/^devr-chat-[0-9a-z]+$/);
    expect(key(CORE, 'enhancer')?.openai.promptCacheKey).toMatch(/^devr-enhancer-/);
    expect(cache.cacheProviderOptions('anthropic', CORE, 'chat')).toBe(undefined);
  });

  it('hashes any text to a short deterministic base-36 key', () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        const k = cache.stableKey(text);
        expect(k).toBe(cache.stableKey(text));
        expect(k).toMatch(/^[0-9a-z]{1,7}$/);
      }),
    );
  });

  it('merges provider options one level deep and returns undefined when nothing is left', () => {
    const merged = cache.mergeProviderOptions({ openai: { a: 1 }, google: { g: true } }, undefined, {
      openai: { b: 2, a: 3 },
    });

    expect(merged).toEqual({ openai: { a: 3, b: 2 }, google: { g: true } });
    expect(cache.mergeProviderOptions(undefined, {})).toBe(undefined);
  });

  it('reads token counts with zero defaults and logs a hit percentage without content', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    expect(cache.cacheUsage(undefined)).toEqual({
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
    });

    const counts = cache.logCacheUsage('probe', {
      inputTokens: 400,
      outputTokens: 9,
      inputTokenDetails: { cacheReadTokens: 100, cacheWriteTokens: 7, noCacheTokens: 293 },
    });

    const line = spy.mock.calls.flat().map(String).join(' ');

    expect(counts).toEqual({ inputTokens: 400, cacheReadTokens: 100, cacheWriteTokens: 7, outputTokens: 9 });
    expect(line).toMatch(/\[cache\] probe input=400 cache_read=100 cache_write=7 output=9 hit=25%/);
  });
});

/* ------------- wire-level checks through stream-text ------------- */

const frame = (event: string | null, payload: unknown) =>
  `${event ? `event: ${event}\n` : ''}data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`;

const eventStream = (frames: string[]) =>
  new Response(frames.join(''), { headers: { 'content-type': 'text/event-stream' } });

function claudeFrames() {
  const usage = { input_tokens: 25, cache_creation_input_tokens: 64, cache_read_input_tokens: 2048, output_tokens: 1 };
  const start = { id: 'msg_x', type: 'message', role: 'assistant', model: 'claude-x', content: [], usage };

  return [
    frame('message_start', { type: 'message_start', message: { ...start, stop_reason: null, stop_sequence: null } }),
    frame('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    frame('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'k' } }),
    frame('content_block_stop', { type: 'content_block_stop', index: 0 }),
    frame('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }),
    frame('message_stop', { type: 'message_stop' }),
  ];
}

function completionFrames(modelId: string, cachedTokens: number) {
  const base = { id: 'cmpl', object: 'chat.completion.chunk', created: 7, model: modelId };
  const usage = { prompt_tokens: 3000, completion_tokens: 3, total_tokens: 3003 };

  return [
    frame(null, { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'k' }, finish_reason: null }] }),
    frame(null, {
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { ...usage, prompt_tokens_details: { cached_tokens: cachedTokens } },
    }),
    frame(null, '[DONE]'),
  ];
}

const textPart = (text: string) => ({ type: 'text' as const, text });

const CHAT = [
  { role: 'user' as const, parts: [textPart('[Model: auto]\n\n[Provider: Anthropic]\n\nMake a notes app')] },
  { role: 'assistant' as const, parts: [textPart('The notes app is ready.')] },
  { role: 'user' as const, parts: [textPart('[Model: claude-x]\n\n[Provider: Anthropic]\n\nAdd tagging support')] },
];

const emptySchema = aiSdk.jsonSchema({ type: 'object', properties: {} });

const TOOLSET = {
  yy_tail: aiSdk.tool({ description: 'tail', inputSchema: emptySchema }),
  bb_head: aiSdk.tool({ description: 'head', inputSchema: emptySchema }),
};

type Service = 'Anthropic' | 'OpenRouter' | 'OpenAI';

interface Capture {
  service: Service;
  modelId: string;
  clock: string;
  adapter: (fetchImpl: typeof fetch) => unknown;
  reply: () => Response;
  chat?: unknown[];
}

async function sendThrough({ service, modelId, clock, adapter, reply, chat = CHAT }: Capture) {
  const sent: any[] = [];
  const lines: string[] = [];

  const fakeFetch = (async (_target: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return reply();
  }) as typeof fetch;

  vi.spyOn(connectorTable[service as keyof typeof connectorTable], 'model').mockReturnValue(
    adapter(fakeFetch) as never,
  );

  for (const level of ['log', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation((...parts) => void lines.push(parts.join(' ')));
  }

  const streamed = await llmStream.streamText({
    messages: chat as typeof CHAT,
    provider: service,
    model: modelId,
    chatMode: 'build',
    teamGuidance: LIBRARY,
    volatileGuidance: clock,
    cacheScope: 'chat',
    options: { maxRetries: 0, tools: TOOLSET },
  });

  await streamed.consumeStream();

  return { body: sent[0], lines };
}

const laterClock = CLOCK.replace('08:40', '09:05');

describe('Anthropic wire format', () => {
  const viaClaude = (clock = CLOCK) =>
    sendThrough({
      service: 'Anthropic',
      modelId: 'claude-x',
      clock,
      adapter: (fetchImpl) => anthropicSdk.createAnthropic({ apiKey: 'k', fetch: fetchImpl })('claude-x'),
      reply: () => eventStream(claudeFrames()),
    });

  it('caches the two leading system blocks and sends the clock block last without a marker', async () => {
    const { body } = await viaClaude();
    const sys = body.system as Array<{ text: string; cache_control?: unknown }>;
    const json = JSON.stringify(body);

    expect(sys.map((s) => s.cache_control)).toEqual([EPHEMERAL, EPHEMERAL, undefined]);
    expect(sys[1].text).toContain(LIBRARY);
    expect(sys[2].text).toBe(CLOCK);
    expect(json.split('It is Thursday').length).toBe(2);
    expect(sys.slice(0, 2).some((s) => s.text.includes('<today>'))).toBe(false);
    expect(json.split('"cache_control"').length - 1).toBeLessThanOrEqual(4);
  });

  it('places message breakpoints on the history end and the latest message', async () => {
    const { body } = await viaClaude();
    const turns = body.messages as Array<{ role: string; content: Array<{ cache_control?: unknown }> }>;

    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user']);
    expect(turns.map((t) => t.content.at(-1)?.cache_control)).toEqual([undefined, EPHEMERAL, EPHEMERAL]);
  });

  it('sends tools in name order and strips routing markers from the messages', async () => {
    const { body } = await viaClaude();

    expect(body.tools.map((t: { name: string }) => t.name)).toEqual(['bb_head', 'yy_tail']);
    expect(JSON.stringify(body.messages)).not.toMatch(/\[(Model|Provider):/);
  });

  it('leaves the cached prefix unchanged when only the clock moves', async () => {
    const before = await viaClaude();
    resetSpies();

    const after = await viaClaude(laterClock);
    const prefixOf = (b: any) => JSON.stringify({ tools: b.tools, head: b.system.slice(0, 2) });

    expect(prefixOf(after.body)).toBe(prefixOf(before.body));
    expect(after.body.system[2].text).not.toBe(before.body.system[2].text);
  });

  it('logs read and write counts but no prompt text', async () => {
    const { lines } = await viaClaude();
    const cacheLine = lines.find((l) => l.includes('[cache]')) ?? '';

    expect(cacheLine).toMatch(/cache_read=2048/);
    expect(cacheLine).toMatch(/cache_write=64/);
    expect(cacheLine).not.toMatch(/tagging|CORE/);
  });
});

describe('OpenRouter wire format for Claude', () => {
  it('adds cache_control to the stable system parts and not to the clock part', async () => {
    const routed = 'anthropic/claude-sonnet-4.6';

    const { body } = await sendThrough({
      service: 'OpenRouter',
      modelId: routed,
      clock: CLOCK,
      adapter: (fetchImpl) => openrouterSdk.createOpenRouter({ apiKey: 'k', fetch: fetchImpl }).chat(routed),
      reply: () => eventStream(completionFrames(routed, 900)),
    });

    const sysParts = (body.messages as Array<{ role: string; content: unknown }>)
      .filter((m) => m.role === 'system')
      .map((m) => (Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }]));

    expect(sysParts).toHaveLength(3);
    expect(sysParts.slice(0, 2).map((parts) => parts.at(-1).cache_control)).toEqual([EPHEMERAL, EPHEMERAL]);
    expect(JSON.stringify(sysParts[2])).toContain('It is Thursday');
    expect(JSON.stringify(sysParts[2]).includes('cache_control')).toBe(false);
  });

  it.each([1, 2, 5])('stays within four breakpoints after %i tool calls made at once', async (calls) => {
    const routed = 'anthropic/claude-sonnet-4.6';

    const results = Array.from({ length: calls }, (_, index) => ({
      type: 'tool-bb_head',
      toolCallId: `call-${index}`,
      state: 'output-available',
      input: {},
      output: { text: `file ${index}` },
    }));

    const { body } = await sendThrough({
      service: 'OpenRouter',
      modelId: routed,
      clock: CLOCK,
      adapter: (fetchImpl) => openrouterSdk.createOpenRouter({ apiKey: 'k', fetch: fetchImpl }).chat(routed),
      reply: () => eventStream(completionFrames(routed, 900)),
      chat: [...CHAT, { role: 'assistant', parts: [{ type: 'step-start' }, ...results] }],
    });

    const toolMessages = (body.messages as Array<{ role: string; cache_control?: unknown }>).filter(
      (message) => message.role === 'tool',
    );

    expect(JSON.stringify(body).split('"cache_control"')).toHaveLength(4 + 1);
    expect(toolMessages).toHaveLength(calls);
    expect(toolMessages.map((message) => Boolean(message.cache_control))).toEqual(
      results.map((_, index) => index === calls - 1),
    );
  });
});

describe('OpenAI wire format', () => {
  const viaOpenAI = (clock: string) =>
    sendThrough({
      service: 'OpenAI',
      modelId: 'gpt-4.1',
      clock,
      adapter: (fetchImpl) => openaiSdk.createOpenAI({ apiKey: 'k', fetch: fetchImpl }).chat('gpt-4.1'),
      reply: () => eventStream(completionFrames('gpt-4.1', 1200)),
    });

  it('puts instructions first and the clock last, with a cache key that ignores the clock', async () => {
    const before = await viaOpenAI(CLOCK);
    resetSpies();

    const after = await viaOpenAI(laterClock);
    const msgs = before.body.messages as Array<{ role: string; content: string }>;
    const isInstruction = (role: string) => role === 'system' || role === 'developer';
    const instructions = msgs.filter((m) => isInstruction(m.role));

    expect(msgs.slice(0, 3).every((m) => isInstruction(m.role))).toBe(true);
    expect(instructions.at(-1)?.content).toBe(CLOCK);
    expect(before.body.prompt_cache_key).toMatch(/^devr-chat-/);
    expect(after.body.prompt_cache_key).toBe(before.body.prompt_cache_key);
    expect(JSON.stringify(before.body)).not.toContain('cache_control');
    expect(before.lines.find((l) => l.includes('[cache]'))).toMatch(/cache_read=1200/);
  });
});
