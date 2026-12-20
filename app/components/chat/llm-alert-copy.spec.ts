import { describe, expect, it } from 'vitest';
import { llmAlertIcon, llmAlertMessage } from './llm-alert-copy';

describe('llmAlertMessage', () => {
  it.each([
    ['authentication', 'Authentication failed with OpenAI. The API key may be wrong or expired.'],
    ['rate_limit', 'Rate limit exceeded for OpenAI. Give it a minute, then retry.'],
    ['quota', 'Quota exceeded for OpenAI. Raise the limit in that account, or use another one.'],
    ['network', 'Could not reach OpenAI. Check your connection and try again.'],
    ['unknown', 'Something went wrong while answering.'],
    [undefined, 'Something went wrong while answering.'],
  ] as const)('%s', (kind, message) => {
    expect(llmAlertMessage(kind, 'OpenAI')).toBe(message);
  });

  it('never prints "undefined" when the provider is missing', () => {
    expect(llmAlertMessage('authentication')).toBe(
      'Authentication failed with the model provider. The API key may be wrong or expired.',
    );
    expect(llmAlertMessage('quota', '  ')).toContain('the model provider');
  });
});

describe('the Cloud setup alert', () => {
  it('says the AI is not configured, without blaming the provider or a key', () => {
    expect(llmAlertMessage('setup', 'Anthropic')).toBe(
      'Devr’s AI isn’t configured on this server yet, so nothing was sent to a model.',
    );
    expect(llmAlertIcon('setup')).toBe('i-ph:wrench-duotone');
  });
});

describe('llmAlertIcon', () => {
  it('has a specific icon per known kind and a generic one otherwise', () => {
    expect(llmAlertIcon('authentication')).toBe('i-ph:key-duotone');
    expect(llmAlertIcon('rate_limit')).toBe('i-ph:clock-duotone');
    expect(llmAlertIcon('unknown')).toBe('i-ph:warning-duotone');
    expect(llmAlertIcon(undefined)).toBe('i-ph:warning-duotone');
  });
});
