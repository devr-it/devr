import { afterEach, vi } from 'vitest';

/* Runs before every test file, in both environments. Must not touch browser globals. */

afterEach(() => {
  vi.clearAllMocks();
});
