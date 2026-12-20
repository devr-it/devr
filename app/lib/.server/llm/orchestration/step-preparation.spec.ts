import type { ModelMessage } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { cachedStepPreparation } from './step-preparation';
import { hasMarker } from '~/lib/.server/llm/prompts/prompt-cache';

const conversation: ModelMessage[] = [
  { role: 'user', content: 'Build a todo app' },
  { role: 'assistant', content: 'Done.' },
  { role: 'user', content: 'Add due dates' },
];

const laterStep: ModelMessage[] = [
  ...conversation,
  { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 't', toolName: 'workspace_read_file', input: {} }] },
  {
    role: 'tool',
    content: [
      { type: 'tool-result', toolCallId: 't', toolName: 'workspace_read_file', output: { type: 'text', value: 'x' } },
    ],
  },
];

describe('cachedStepPreparation', () => {
  it('leaves the first step alone apart from the forwarded settings', async () => {
    const onStepStart = vi.fn();

    const prepare = cachedStepPreparation({
      strategy: 'anthropic',
      historyIndex: 1,
      modelName: 'claude-sonnet-4',
      onStepStart,
      forward: () => ({ toolChoice: 'required' }),
    });

    expect(await prepare({ stepNumber: 0, messages: conversation })).toEqual({ toolChoice: 'required' });
    expect(onStepStart).toHaveBeenCalledOnce();
  });

  it('moves the newest-message breakpoint on later steps', async () => {
    const prepare = cachedStepPreparation({ strategy: 'anthropic', historyIndex: 1, modelName: 'claude-sonnet-4' });
    const { messages } = await prepare({ stepNumber: 2, messages: laterStep });

    expect(messages?.map((message) => hasMarker(message as never))).toEqual([false, true, false, false, true]);
  });

  it('relaxes a forced tool choice for models that refuse one', async () => {
    const prepare = cachedStepPreparation({
      strategy: 'none',
      historyIndex: 1,
      modelName: 'claude-opus-5-5',
      forward: () => ({ toolChoice: { type: 'tool', toolName: 'build_plan' } }),
    });

    expect((await prepare({ stepNumber: 0, messages: conversation })).toolChoice).toBe('auto');
  });

  it("puts Claude's step guidance after the conversation instead of in the system prompt", async () => {
    const prepare = cachedStepPreparation({
      strategy: 'anthropic',
      historyIndex: 1,
      modelName: 'claude-sonnet-4',
      forward: () => ({ stepGuidance: 'Run the checks next.', instructions: 'replaced', toolChoice: 'auto' }),
    });

    const settings = await prepare({ stepNumber: 0, messages: conversation });

    expect(settings).not.toHaveProperty('instructions');
    expect(settings.toolChoice).toBe('auto');
    expect(settings.messages?.slice(0, 3)).toEqual(conversation);
    expect(settings.messages?.at(-1)).toEqual({
      role: 'system',
      content: 'Run the checks next.',
      providerOptions: { anthropic: { clearAt: 'next_user_message' } },
    });
  });

  it('closes with the guidance, after the cached part, for Claude through OpenRouter', async () => {
    const prepare = cachedStepPreparation({
      strategy: 'openrouter-claude',
      historyIndex: 1,
      modelName: 'anthropic/claude-opus-5.5',
      forward: () => ({ stepGuidance: 'Run the checks next.', instructions: 'replaced' }),
    });

    const settings = await prepare({ stepNumber: 1, messages: laterStep });
    const note = settings.messages?.at(-1);

    expect(settings).not.toHaveProperty('instructions');
    expect(settings.messages).toHaveLength(laterStep.length + 1);
    expect(note?.role).toBe('user');
    expect(note?.content).toContain('Run the checks next.');
    expect(note?.content).toContain('not from the person');
    expect(hasMarker(note as never)).toBe(false);
  });

  it('keeps the instructions and drops the guidance text for other services', async () => {
    const prepare = cachedStepPreparation({
      strategy: 'openai',
      historyIndex: 1,
      modelName: 'gpt-5.5',
      forward: async () => ({ stepGuidance: 'Run the checks next.', instructions: 'Step rules' }),
    });

    const settings = await prepare({ stepNumber: 3, messages: laterStep });

    expect(settings.instructions).toBe('Step rules');
    expect(settings).not.toHaveProperty('stepGuidance');
    expect(settings.messages).toEqual(laterStep);
  });
});
