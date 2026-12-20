import { it, describe, expect } from 'vitest';
import * as ctxOpt from './context-optimization';

type Flags = Parameters<typeof ctxOpt.shouldOptimizeRequestContext>[0];

const baseline: Flags = { enabled: true, hasFiles: true, agentLoopEnabled: false, isInitialTemplateRequest: false };
const withFlags = (patch: Partial<Flags>) => ctxOpt.shouldOptimizeRequestContext({ ...baseline, ...patch });
const asTurns = (...roles: string[]) => roles.map((role) => ({ role }));

describe('shouldOptimizeRequestContext / getRecentChatStart', () => {
  it('skips summarising when the native agent loop drives the request', () => {
    expect(withFlags({ agentLoopEnabled: true })).toBe(false);
  });

  it('optimises only when enabled, with files, outside the first template request', () => {
    expect(withFlags({})).toBe(true);
    expect(withFlags({ enabled: undefined })).toBe(false);
    expect(withFlags({ enabled: false })).toBe(false);
    expect(withFlags({ hasFiles: false })).toBe(false);
    expect(withFlags({ isInitialTemplateRequest: true })).toBe(false);
  });

  it('starts at the user message for a short two-turn exchange', () => {
    expect(ctxOpt.getRecentChatStart(asTurns('user', 'assistant'))).toBe(0);
  });

  it('keeps the latest user turn and every tool result that follows it', () => {
    const turns = asTurns('user', 'assistant', 'user', 'assistant', 'assistant', 'assistant', 'assistant');
    expect(ctxOpt.getRecentChatStart(turns)).toBe(2);
  });

  it('falls back to the last three messages when the latest user turn is closer than that', () => {
    expect(ctxOpt.getRecentChatStart(asTurns('user', 'assistant', 'user', 'assistant', 'user'))).toBe(2);
  });

  it('handles histories without any user message', () => {
    expect(ctxOpt.getRecentChatStart([])).toBe(0);
    expect(ctxOpt.getRecentChatStart(asTurns('assistant', 'assistant', 'assistant', 'assistant', 'assistant'))).toBe(2);
  });
});
