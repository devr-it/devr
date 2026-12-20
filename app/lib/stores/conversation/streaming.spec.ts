import { expect, it } from 'vitest';
import { createStreamPublisher, streamingState } from './streaming';

it('keeps the active screen busy when an older chat unmounts', () => {
  const previous = createStreamPublisher();
  const current = createStreamPublisher();
  previous(true);
  current(true);
  previous(false);
  previous(false);
  expect(streamingState.get()).toBe(true);
  current(false);
  expect(streamingState.get()).toBe(false);
});
