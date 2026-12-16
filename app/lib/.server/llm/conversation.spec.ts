import { describe, expect, it } from 'vitest';
import { prepareConversation, withoutReplyNoise } from './conversation';
import { DEFAULT_PROVIDER_NAME } from '~/lib/models/catalog';
import { DEFAULT_MODEL } from '~/utils/constants';

const text = (value: string) => ({ type: 'text' as const, text: value });

describe('withoutReplyNoise', () => {
  it('removes shown thinking in both stored forms', () => {
    expect(withoutReplyNoise('<div class=\\"__devrThought__\\">hmm</div>Answer')).toBe('Answer');
    expect(withoutReplyNoise('<div class="__devrThought__">hmm\nmore</div>Answer')).toBe('Answer');
    expect(withoutReplyNoise('<think>a</think> One <think>b</think>')).toBe('One');
  });

  it('removes lockfile contents but keeps other files', () => {
    const lock = '<devrAction type="file" filePath="package-lock.json">{"huge":true}</devrAction>';
    const app = '<devrAction type="file" filePath="src/App.tsx">x</devrAction>';

    expect(withoutReplyNoise(`${lock}${app}`)).toBe(app);
  });
});

describe('prepareConversation', () => {
  it('reads the model and service from the newest user message and strips its markers', () => {
    const prepared = prepareConversation([
      { id: 'u1', role: 'user', parts: [text('[Model: old]\n\n[Provider: OpenAI]\n\nFirst')] },
      { id: 'a1', role: 'assistant', parts: [text('[Model: kept]\n\nreply')] },
      { id: 'u2', role: 'user', parts: [text('[Model: claude-opus-5-5]\n\n[Provider: Anthropic]\n\nSecond')] },
    ]);

    expect(prepared.model).toBe('claude-opus-5-5');
    expect(prepared.provider).toBe('Anthropic');
    expect(prepared.messages.map((message) => message.content)).toEqual(['First', '[Model: kept]\n\nreply', 'Second']);
    expect(prepared.messages[2]).toMatchObject({ id: 'u2', parts: [text('Second')] });
  });

  it('strips markers from the first text part only and keeps other parts', () => {
    const image = { type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AA' };

    const [message] = prepareConversation([
      {
        role: 'user',
        parts: [image, text('[Model: m]\n\n[Provider: P]\n\nLook'), text(' [Provider: X]\n\nliteral')],
      } as { role: 'user'; parts: never[] },
    ]).messages;

    expect(message.parts).toEqual([image, text('Look'), text('[Provider: X]\n\nliteral')]);
    expect(message.content).toBe('Look[Provider: X]\n\nliteral');
  });

  it('lets a pinned model and provider win over the markers', () => {
    const prepared = prepareConversation([{ role: 'user', parts: [text('[Model: a]\n\n[Provider: B]\n\nHi')] }], {
      model: 'pinned',
      provider: 'Pinned',
    });

    expect([prepared.model, prepared.provider]).toEqual(['pinned', 'Pinned']);
  });

  it('falls back to the defaults without a user message', () => {
    const prepared = prepareConversation([{ role: 'assistant', parts: [text('hello')] }]);

    expect([prepared.model, prepared.provider]).toEqual([DEFAULT_MODEL, DEFAULT_PROVIDER_NAME]);
  });

  it('rebuilds a stored message that has no parts', () => {
    const [message] = prepareConversation([
      { role: 'user', content: '[Model: m]\n\n[Provider: P]\n\n<think>x</think>Plain', parts: [] } as {
        role: 'user';
        parts: never[];
      },
    ]).messages;

    expect(message.content).toBe('Plain');
    expect(message.parts).toEqual([text('Plain')]);
  });

  it('does not change the messages it was given', () => {
    const original = { role: 'user' as const, parts: [text('[Model: m]\n\nHi')] };

    prepareConversation([original]);

    expect(original.parts[0].text).toBe('[Model: m]\n\nHi');
  });
});
