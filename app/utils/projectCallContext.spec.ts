import { it, expect, describe } from 'vitest';
import { callTarget, type ProjectCallContext } from './projectCallContext';

const resolveCtx = (issued: ProjectCallContext | undefined, live: ProjectCallContext, switchedChat: boolean) =>
  callTarget({ issued, live, switchedChat });

describe('callTarget', () => {
  it('follows a brand-new chat into its first persisted id when the generation advances by one', () => {
    expect(resolveCtx({ generation: 10 }, { generation: 11, chatId: 'c-9' }, false)).toEqual({
      generation: 11,
      chatId: 'c-9',
    });
  });

  it('returns the origin itself while the project is unchanged', () => {
    const origin = { generation: 2, chatId: 'c-1' };

    expect(resolveCtx(origin, { generation: 2, chatId: 'c-1' }, false)).toBe(origin);
  });

  it('returns nothing without an origin', () => {
    expect(resolveCtx(undefined, { generation: 1 }, false)).toBeUndefined();
  });

  it.each([
    ['the chat was switched', { generation: 10 }, { generation: 11, chatId: 'c-9' }, true],
    ['the generation jumped by two', { generation: 10 }, { generation: 12, chatId: 'c-9' }, false],
    ['a persisted chat id changed', { generation: 10, chatId: 'c-8' }, { generation: 11, chatId: 'c-9' }, false],
  ])('invalidates the call when %s', (_label, origin, active, switched) => {
    expect(resolveCtx(origin, active, switched)).toBeUndefined();
  });
});
