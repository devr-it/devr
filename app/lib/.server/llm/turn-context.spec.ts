import { beforeEach, describe, expect, it } from 'vitest';
import { freezeTurnContext, resetTurnContextForTests, turnKeyFor } from './turn-context';

describe('freezeTurnContext', () => {
  beforeEach(() => resetTurnContextForTests());

  it('keeps the first context of a turn for every later call in that turn', () => {
    const key = turnKeyFor('build', [
      { id: 'u1', role: 'user' },
      { id: 'a1', role: 'assistant' },
    ]);
    expect(freezeTurnContext(key, { context: 'files v1', volatile: '10:00' }).context).toBe('files v1');
    expect(freezeTurnContext(key, { context: 'files v2', volatile: '10:15' })).toEqual({
      context: 'files v1',
      volatile: '10:00',
    });
  });

  it('starts fresh when the person sends a new message', () => {
    freezeTurnContext(turnKeyFor('build', [{ id: 'u1', role: 'user' }]), { context: 'old' });

    const next = turnKeyFor('build', [
      { id: 'u1', role: 'user' },
      { id: 'a1', role: 'assistant' },
      { id: 'u2', role: 'user' },
    ]);
    expect(freezeTurnContext(next, { context: 'new' }).context).toBe('new');
  });

  it('does nothing without a turn', () => {
    expect(freezeTurnContext(undefined, { context: 'x' }).context).toBe('x');
    expect(turnKeyFor('build', [{ role: 'user' }])).toBeUndefined();
  });
});
