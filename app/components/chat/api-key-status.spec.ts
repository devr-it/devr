import { describe, expect, it, vi } from 'vitest';
import { createServerKeyCheck, keyStatus, parseStoredKeys } from './api-key-status';

describe('stored API keys', () => {
  it('reads the keys cookie', () => {
    expect(parseStoredKeys('{"OpenAI":"sk-1","Anthropic":"a-2"}')).toEqual({ OpenAI: 'sk-1', Anthropic: 'a-2' });
  });

  it('reads a missing, damaged or foreign cookie as no keys instead of throwing', () => {
    expect(parseStoredKeys(undefined)).toEqual({});
    expect(parseStoredKeys('{oops')).toEqual({});
    expect(parseStoredKeys('["sk"]')).toEqual({});
    expect(parseStoredKeys('null')).toEqual({});
    expect(parseStoredKeys('{"OpenAI":"sk","bad":42}')).toEqual({ OpenAI: 'sk' });
  });

  it('returns the same object for the same cookie, so memoised readers stay stable', () => {
    expect(parseStoredKeys('{"A":"1"}')).toBe(parseStoredKeys('{"A":"1"}'));
  });
});

describe('key status', () => {
  it('prefers a typed key, then a server key', () => {
    expect(keyStatus('sk', true)).toEqual({ set: true, label: 'Set via UI' });
    expect(keyStatus('', true)).toEqual({ set: true, label: 'Set via environment variable' });
    expect(keyStatus('', false).set).toBe(false);
  });
});

describe('server key check', () => {
  it('asks once per service and shares the answer', async () => {
    const ask = vi.fn(async (provider: string) => provider === 'OpenAI');
    const check = createServerKeyCheck(ask);

    await expect(Promise.all([check('OpenAI'), check('OpenAI'), check('Groq')])).resolves.toEqual([true, true, false]);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('asks again after a failed check', async () => {
    const ask = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(true);
    const check = createServerKeyCheck(ask);

    await expect(check('OpenAI')).rejects.toThrow('offline');
    await expect(check('OpenAI')).resolves.toBe(true);
    expect(ask).toHaveBeenCalledTimes(2);
  });
});
