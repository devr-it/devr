import { APICallError, jsonSchema, simulateReadableStream, tool, toUIMessageStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe as group, expect as want, it as check, vi } from 'vitest';
import { streamText } from './stream-text';
import { CONNECTORS } from '~/lib/.server/models';
import { PROVIDER_METADATA } from '~/lib/models/catalog';

const ROUTER = 'OpenRouter';
const ROUTER_MODEL = PROVIDER_METADATA.OpenRouter.staticModels[0].name;

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 4, text: 4, reasoning: 0 },
};

function scriptedModel(parts: unknown[]) {
  const model = new MockLanguageModelV4({
    doStream: async () => ({ stream: simulateReadableStream({ chunks: parts as never[] }) }),
  });
  vi.spyOn(CONNECTORS.OpenRouter, 'model').mockReturnValue(model);

  return model;
}

/** A provider failure whose every field carries something that must never reach the logs. */
function leakyFailure() {
  return new APICallError({
    message: 'Unsupported parameter: secret-provider-detail',
    url: 'https://llm.example/v1?api_key=secret-key',
    requestBodyValues: { prompt: 'secret-question' },
    responseBody: 'secret-body',
    statusCode: 400,
  });
}

function quietConsole() {
  return {
    info: vi.spyOn(console, 'log').mockImplementation(() => undefined),
    error: vi.spyOn(console, 'error').mockImplementation(() => undefined),
  };
}

afterEach(() => void vi.restoreAllMocks());

group('streamText through the OpenRouter connector', () => {
  const routings = [
    ['without routing preferences', undefined],
    ['with routing preferences', { require_parameters: false, order: ['secret-route-choice'] }],
  ] as const;

  for (const [label, routing] of routings) {
    check(`passes provider routing on and logs a redacted error summary (${label})`, async () => {
      const consoleSpies = quietConsole();
      const model = scriptedModel([{ type: 'error', error: leakyFailure() }]);

      const run = await streamText({
        provider: ROUTER,
        model: ROUTER_MODEL,
        messages: [{ role: 'user', parts: [{ type: 'text', text: 'secret-question' }] }],
        options: {
          maxRetries: 0,
          tools: {
            workspace_read_file: tool({ inputSchema: jsonSchema({ type: 'object', description: 'secret-schema' }) }),
          },
          ...(routing === undefined ? {} : { providerOptions: { openrouter: { provider: routing } } }),
        },
      });

      const ui = await Array.fromAsync(toUIMessageStream({ stream: run.stream, onError: () => 'Something failed' }));

      want(model.doStreamCalls).toHaveLength(1);
      want(model.doStreamCalls[0].providerOptions?.openrouter?.provider).toStrictEqual(routing);
      want(ui).toContainEqual({ type: 'error', errorText: 'Something failed' });

      const logged = consoleSpies.info.mock.calls.flat().join('\n');
      want(logged).toMatch(/type=APICallError, status=400, retryable=false, reason=unsupported/);
      want(logged.includes('secret-')).toBe(false);
      want(consoleSpies.error).not.toHaveBeenCalled();
    });
  }

  check('streams plain text and hands every chunk to the caller hook', async () => {
    quietConsole();

    const model = scriptedModel([
      { type: 'stream-start', warnings: [] },
      { type: 'text-start', id: 'say' },
      { type: 'text-delta', id: 'say', delta: 'Hello ' },
      { type: 'text-delta', id: 'say', delta: 'there' },
      { type: 'text-end', id: 'say' },
      { type: 'finish', usage, finishReason: { unified: 'stop', raw: 'stop' } },
    ]);

    const seen: string[] = [];

    const run = await streamText({
      provider: ROUTER,
      model: ROUTER_MODEL,
      messages: [{ role: 'user', parts: [{ type: 'text', text: 'greet me' }] }],
      options: { maxRetries: 0, system: 'Always be brief.', onChunk: ({ chunk }) => void seen.push(chunk.type) },
    });

    want(await run.text).toBe('Hello there');
    want(seen.filter((type) => type === 'text-delta')).toHaveLength(2);

    const call = model.doStreamCalls[0];
    const systemText = JSON.stringify(call.prompt.filter((message) => message.role === 'system'));
    want(systemText).toContain('Always be brief.');
    want(JSON.stringify(call.prompt)).toContain('greet me');
  });

  check('falls back to the first offered model when the requested one is unknown', async () => {
    quietConsole();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const model = scriptedModel([
      { type: 'text-start', id: 'x' },
      { type: 'text-delta', id: 'x', delta: 'ok' },
      { type: 'text-end', id: 'x' },
      { type: 'finish', usage, finishReason: { unified: 'stop', raw: 'stop' } },
    ]);

    const run = await streamText({
      provider: ROUTER,
      model: 'no-such-model/at-all',
      messages: [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
      options: { maxRetries: 0 },
    });

    want(await run.text).toBe('ok');
    want(model.doStreamCalls).toHaveLength(1);
    want(vi.mocked(CONNECTORS.OpenRouter.model).mock.calls[0]).toContain(ROUTER_MODEL);
  });
});
