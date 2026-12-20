import { describe, expect, it, vi } from 'vitest';

vi.mock('./build.client', () => ({
  BuildFailedError: class extends Error {
    constructor(
      message: string,
      readonly output: string,
    ) {
      super(message);
    }
  },
}));

const build = await import('./build.client');
const { publishProblem } = await import('./publish-problem');

describe('what Publish says when it fails', () => {
  it('keeps the build output apart from the sentence', () => {
    const problem = publishProblem(new build.BuildFailedError('The build failed.', 'vite: exit 1 at src/App.tsx'));

    expect(problem.message).not.toMatch(/vite|exit|App\.tsx/);
    expect(problem.output).toContain('vite: exit 1');
    expect(problem.fixable).toBe(true);
  });

  it('treats a missing start page as something Devr can fix', () => {
    const problem = publishProblem(new Error('The build has no index.html at its root, so there is nothing to open.'));

    expect(problem.message).not.toMatch(/index\.html/);
    expect(problem.fixable).toBe(true);
  });

  it.each(['Request failed (502)', 'TypeError: x is not a function', 'connect ECONNREFUSED 10.0.0.1:5432'])(
    'never shows raw text: %s',
    (raw) => {
      expect(publishProblem(new Error(raw))).toEqual({ message: 'Could not publish. Try again.' });
    },
  );

  it('shows our own plain sentences as they are', () => {
    const text = 'Only the project owner or an admin can promote to Prod.';
    expect(publishProblem(new Error(text))).toEqual({ message: text });
  });
});
