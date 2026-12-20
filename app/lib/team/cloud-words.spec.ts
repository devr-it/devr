import { describe, expect, it } from 'vitest';
import { CLOUD_WORDS, mentionsSetup } from './cloud-words';

describe('words for Devr Cloud customers', () => {
  it('never talk about setup themselves', () => {
    for (const words of Object.values(CLOUD_WORDS)) {
      expect(mentionsSetup(words)).toBe(false);
    }
  });

  it.each([
    'Add an API key in Settings.',
    'Check your provider settings and try again.',
    'Set OPENAI_API_KEY in .env',
    'Start Docker, then try again.',
    'Ask an admin to set APP_HOST_DOMAIN.',
    'The selected model was not found.',
    'Anthropic rejected the request',
  ])('recognises setup wording: %s', (text) => {
    expect(mentionsSetup(text)).toBe(true);
  });

  it.each([
    'You can only look at this project. Ask its owner to let you edit.',
    'Monthly limit reached. Try again next month.',
    'The message is too long. Shorten it and try again.',
  ])('lets plain sentences through: %s', (text) => {
    expect(mentionsSetup(text)).toBe(false);
  });
});
