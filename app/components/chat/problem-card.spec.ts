import { describe, expect, it } from 'vitest';
import { problemCardCopy, repairRequest } from './problem-card';

describe('problemCardCopy', () => {
  it('names the source of the problem', () => {
    expect(problemCardCopy({ title: 'x', source: 'preview' }).heading).toBe('The preview shows an error');
    expect(problemCardCopy({ title: 'x', source: 'terminal' }).heading).toBe('A command failed');
  });

  it('keeps an app-test heading as written', () => {
    expect(problemCardCopy({ title: 'The app test found problems', source: 'preview' }).heading).toBe(
      'The app test found problems',
    );
  });

  it('explains what happened unless an auto-fix note replaces it', () => {
    expect(problemCardCopy({ title: 'x', source: 'preview' }).explanation).toBe(
      'The app hit an error while running in the preview. Devr can find the cause and fix it.',
    );
    expect(problemCardCopy({ title: 'x', source: 'terminal' }).explanation).toBe(
      'A command failed while building the app. Devr can find the cause and fix it.',
    );
    expect(problemCardCopy({ title: 'x', source: 'terminal' }, 'Auto-fix paused').explanation).toBe('Auto-fix paused');
  });

  it('hides the fix button only while Devr is repairing on its own', () => {
    expect(problemCardCopy({ title: 'x', source: 'terminal' }).offerFix).toBe(true);
    expect(problemCardCopy({ title: 'x', source: 'terminal' }, 'Auto-fix paused').offerFix).toBe(true);
    expect(problemCardCopy({ title: 'x', source: 'terminal' }, 'Devr is fixing this automatically…').offerFix).toBe(
      false,
    );
  });
});

describe('repairRequest', () => {
  it('fences the error output with a language fitting its source', () => {
    expect(repairRequest({ content: 'boom', source: 'preview' })).toBe('*Fix this preview error* \n```js\nboom\n```\n');
    expect(repairRequest({ content: 'exit 1', source: 'terminal' })).toBe(
      '*Fix this terminal error* \n```sh\nexit 1\n```\n',
    );
  });
});
