import { describe, expect, it } from 'vitest';
import { isEnvFile, secretSpan } from './EnvMasking';

describe('isEnvFile', () => {
  it('recognises dotenv files wherever they live', () => {
    expect(isEnvFile('.env')).toBe(true);
    expect(isEnvFile('/app/.env.local')).toBe(true);
    expect(isEnvFile('config/.env')).toBe(true);
  });

  it('leaves other files alone', () => {
    expect(isEnvFile(undefined)).toBe(false);
    expect(isEnvFile('src/environment.ts')).toBe(false);
    expect(isEnvFile('README.md')).toBe(false);
  });
});

describe('secretSpan', () => {
  it('covers everything after the first equals sign', () => {
    expect(secretSpan('API_KEY=abc=123')).toEqual({ start: 8, end: 15 });
  });

  it('skips comments, bare keys and empty values', () => {
    expect(secretSpan('  # TOKEN=hidden')).toBeNull();
    expect(secretSpan('JUST_A_KEY')).toBeNull();
    expect(secretSpan('EMPTY=')).toBeNull();
    expect(secretSpan('=value')).toBeNull();
  });
});
