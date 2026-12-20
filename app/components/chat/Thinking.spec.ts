import { describe, expect, it } from 'vitest';
import { isModelThinking } from './Thinking';

const reply = (...parts: Record<string, unknown>[]) => ({ id: 'a', role: 'assistant', parts });
const ask = { id: 'u', role: 'user', parts: [{ type: 'text', text: 'hi' }] };

describe('isModelThinking', () => {
  it('is false once nothing is streaming', () => {
    expect(isModelThinking([ask], false)).toBe(false);
  });

  it('is true while the answer has not started', () => {
    expect(isModelThinking([ask], true)).toBe(true);
    expect(isModelThinking([], true)).toBe(true);
    expect(isModelThinking([ask, reply()], true)).toBe(true);
  });

  it('follows the reasoning part until it is done', () => {
    expect(isModelThinking([reply({ type: 'reasoning', text: 'x', state: 'streaming' })], true)).toBe(true);
    expect(isModelThinking([reply({ type: 'reasoning', text: 'x', state: 'done' })], true)).toBe(false);
  });

  it('stops once visible text arrives', () => {
    expect(isModelThinking([reply({ type: 'text', text: '  ' })], true)).toBe(true);
    expect(isModelThinking([reply({ type: 'text', text: 'Sure' })], true)).toBe(false);
  });

  it('thinks again after a tool has its result, but not while the tool runs', () => {
    const tool = (state: string) => ({ type: 'tool-workspace_read_file', toolCallId: 't', state, input: {} });

    expect(isModelThinking([reply(tool('input-available'))], true)).toBe(false);
    expect(isModelThinking([reply(tool('output-available'))], true)).toBe(true);
    expect(isModelThinking([reply(tool('output-error'))], true)).toBe(true);
  });

  it('only looks at the current step', () => {
    const message = reply({ type: 'text', text: 'Earlier' }, { type: 'step-start' });
    expect(isModelThinking([message], true)).toBe(true);
  });
});
