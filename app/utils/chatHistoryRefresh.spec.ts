import * as fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { keepsScreen as keepLive, type Reread } from './chatHistoryRefresh';

const settled: Reread = {
  loaded: true,
  sameChat: true,
  onScreen: 4,
  stored: 4,
};

describe('keeping on-screen messages when the stored chat is re-read', () => {
  it('matches the rule "hydrated, same chat, both sides nonempty" for any input', () => {
    const state = fc.record({
      loaded: fc.boolean(),
      sameChat: fc.boolean(),
      onScreen: fc.nat({ max: 500 }),
      stored: fc.nat({ max: 500 }),
    });

    fc.assert(
      fc.property(state, (s) => {
        const wanted = s.loaded && s.sameChat && s.onScreen >= 1 && s.stored >= 1;
        expect(keepLive(s)).toBe(wanted);
      }),
    );
  });

  it('keeps what is on screen after a save of the open chat, even when the screen is ahead of storage', () => {
    expect(keepLive(settled)).toBe(true);
    expect(keepLive({ ...settled, onScreen: 9, stored: 1 })).toBe(true);
  });

  it.each<[string, Partial<Reread>]>([
    ['another chat was opened', { sameChat: false }],
    ['nothing is on screen yet', { onScreen: 0 }],
    ['storage holds no messages', { stored: 0 }],
    ['the first load has not been applied', { loaded: false }],
  ])('takes the stored messages when %s', (_reason, change) => {
    expect(keepLive({ ...settled, ...change })).toBe(false);
  });
});
