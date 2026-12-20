import { describe, expect, it, vi } from 'vitest';
import { installConsoleRedaction, redactError, redactSecrets, redactValue } from './redact';

const ANTHROPIC = 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const OPENAI = 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWx0123456789';
const GHP = 'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz012345';
const PAT = 'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz';
const RAILWAY = '3f2a9c1e-7b4d-4e8f-9a0b-1c2d3e4f5a6b';

describe('redactSecrets', () => {
  it.each([
    [`key ${ANTHROPIC} failed`, 'sk-ant-[REDACTED]'],
    [`OpenAI said: invalid key ${OPENAI}`, 'sk-[REDACTED]'],
    [`push with ${GHP}`, 'ghp_[REDACTED]'],
    [`token ${PAT}`, 'github_pat_[REDACTED]'],
    ['Authorization: Bearer abc.def.ghi-1234567890', 'Bearer [REDACTED]'],
    [`RAILWAY_API_TOKEN=${RAILWAY}`, 'RAILWAY_API_TOKEN=[REDACTED]'],
    [`{"Project-Access-Token": "${RAILWAY}"}`, '"Project-Access-Token": "[REDACTED]"'],
    ['postgres://devr:hunter2secret@db.internal:5432/app', 'postgres://devr:[REDACTED]@db.internal'],
    ['{"apiKey":"abcdef123456"}', '"apiKey":"[REDACTED]"'],
    ['https://x.test/cb?token=abcdef123456&ok=1', 'token=[REDACTED]&ok=1'],
    ['sk_live_abcdefgh12345678', 'sk_live_[REDACTED]'],
    ['https://hooks.slack.com/services/T000/B000/XXXXXXXX', 'hooks.slack.com/services/[REDACTED]'],
  ])('redacts %s', (input, expected) => {
    const output = redactSecrets(input);
    expect(output).toContain(expected);
    expect(output).not.toMatch(/AbCdEfGh|hunter2|abcdef123456|abcdefgh12345678|3f2a9c1e|XXXXXXXX/);
  });

  it('leaves ordinary text and ids alone', () => {
    const text = `Project ${RAILWAY} deployed; task-runner-for-everyone ok; GitHub token is required`;
    expect(redactSecrets(text)).toBe(text);
  });

  it('redacts errors, stacks and nested log values', () => {
    const error = new Error(`401 from upstream with ${ANTHROPIC}`);
    expect(redactError(error)).not.toContain('AbCdEf');

    const value = redactValue({
      headers: { authorization: 'Bearer zzzzzzzzzzzz' },
      note: `uses ${GHP}`,
      list: [OPENAI],
    });
    expect(JSON.stringify(value)).not.toMatch(/zzzz|AbCdEf/);
  });

  it('console redaction wraps every method once', () => {
    const calls: unknown[][] = [];

    const fake = {
      log: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      debug: vi.fn(),
      trace: vi.fn(),
      error: (...args: unknown[]) => calls.push(args),
    };
    installConsoleRedaction(fake as unknown as Console);
    installConsoleRedaction(fake as unknown as Console);
    (fake as unknown as Console).error('failed', new Error(`bad ${GHP}`), { token: 'x'.repeat(20) });

    expect(JSON.stringify(calls)).not.toMatch(/AbCdEf|xxxxxxxx/);
    expect(calls).toHaveLength(1);
  });
});
