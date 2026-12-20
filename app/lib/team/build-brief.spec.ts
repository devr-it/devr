import { describe, expect, it } from 'vitest';
import { briefPrompt, parseBrief } from './build-brief';

describe('build brief', () => {
  it('falls back to safe defaults for bad input', () => {
    expect(parseBrief(null)).toEqual({ stack: 'auto', mvp: true });
    expect(parseBrief({ stack: 'cobol', mvp: 'yes' })).toEqual({ stack: 'auto', mvp: true });

    // The working-app rules are always on, whatever an old client sends.
    expect(parseBrief({ stack: 'fastapi', mvp: false })).toEqual({ stack: 'fastapi', mvp: true });
  });

  it('gives full stack and working-app rules on the first build only', () => {
    const first = briefPrompt({ stack: 'fastapi', mvp: true }, 1);
    expect(first).toContain('FastAPI');
    expect(first).toContain('complete, working app, not a mock-up');

    const later = briefPrompt({ stack: 'fastapi', mvp: true }, 3);
    expect(later).not.toContain('FastAPI');
    expect(later).toContain('keep every existing page');
  });

  it('always asks for a working app, even with no stack chosen', () => {
    expect(briefPrompt({ stack: 'auto', mvp: false }, 1)).toContain('complete, working app');
  });
});
