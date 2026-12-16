import * as fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { shouldPreserveChatMessagesOnRefresh as keepLive } from './chatHistoryRefresh';

type RefreshState = Parameters<typeof keepLive>[0];

const settled: RefreshState = {
  hasAppliedInitialMessages: true,
  chatChanged: false,
  currentMessageCount: 4,
  storedMessageCount: 4,
};

describe('keeping on-screen messages when the stored chat is re-read', () => {
  it('matches the rule "hydrated, same chat, both sides nonempty" for any input', () => {
    const state = fc.record({
      hasAppliedInitialMessages: fc.boolean(),
      chatChanged: fc.boolean(),
      currentMessageCount: fc.nat({ max: 500 }),
      storedMessageCount: fc.nat({ max: 500 }),
    });

    fc.assert(
      fc.property(state, (s) => {
        const wanted =
          s.hasAppliedInitialMessages && !s.chatChanged && s.currentMessageCount >= 1 && s.storedMessageCount >= 1;
        expect(keepLive(s)).toBe(wanted);
      }),
    );
  });

  it('keeps what is on screen after a save of the open chat, even when the screen is ahead of storage', () => {
    expect(keepLive(settled)).toBe(true);
    expect(keepLive({ ...settled, currentMessageCount: 9, storedMessageCount: 1 })).toBe(true);
  });

  it.each<[string, Partial<RefreshState>]>([
    ['another chat was opened', { chatChanged: true }],
    ['nothing is on screen yet', { currentMessageCount: 0 }],
    ['storage holds no messages', { storedMessageCount: 0 }],
    ['the first load has not been applied', { hasAppliedInitialMessages: false }],
  ])('takes the stored messages when %s', (_reason, change) => {
    expect(keepLive({ ...settled, ...change })).toBe(false);
  });
});
