import { expect, it, vi } from 'vitest';
import { readContext } from './context-request';

const model = vi.hoisted(() => vi.fn(() => 'model'));
vi.mock('~/lib/.server/models', () => ({
  resolveProvider: () => ({ name: 'Example' }),
  findModel: async () => undefined,
  providerModels: async () => [{ name: 'available-model' }],
  languageModel: model,
}));
vi.mock('ai', async (original) => ({
  ...(await original<typeof import('ai')>()),
  generateText: async () => ({ text: 'notes' }),
}));

it('uses the offered model and removes every reasoning block from context', async () => {
  const request = readContext({
    model: 'missing-model',
    messages: [
      { id: 'm', role: 'assistant', parts: [{ type: 'text', text: '<think>one</think>answer<think>two</think>' }] },
    ],
  });
  expect(request.transcript[0].text).toBe('answer');
  await expect(request.ask('summarize', 'input')).resolves.toBe('notes');
  expect(model).toHaveBeenCalledWith('Example', 'available-model', expect.any(Object));
});
