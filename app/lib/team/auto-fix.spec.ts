import { describe, expect, it } from 'vitest';
import { autoFixMessage, EMPTY_AUTO_FIX, MAX_AUTO_FIXES, recordAutoFix, shouldAutoFix } from './auto-fix';
import type { ActionAlert } from '~/types/actions';

const alert = (description: string, source: 'preview' | 'terminal' = 'preview'): ActionAlert => ({
  type: source,
  title: 'Error',
  description,
  content: `at App.tsx:${Math.floor(Math.random() * 100)}`,
  source,
});

describe('auto-fix', () => {
  it('fixes automatically only in Auto-accept mode and when idle', () => {
    expect(shouldAutoFix({ alert: alert('x'), chatMode: 'build', busy: false, state: EMPTY_AUTO_FIX })).toBe(true);
    expect(shouldAutoFix({ alert: alert('x'), chatMode: 'discuss', busy: false, state: EMPTY_AUTO_FIX })).toBe(false);
    expect(shouldAutoFix({ alert: alert('x'), chatMode: 'build', busy: true, state: EMPTY_AUTO_FIX })).toBe(false);
    expect(shouldAutoFix({ alert: undefined, chatMode: 'build', busy: false, state: EMPTY_AUTO_FIX })).toBe(false);
  });

  it(`stops after ${MAX_AUTO_FIXES} rounds`, () => {
    let state = EMPTY_AUTO_FIX;

    for (let round = 0; round < MAX_AUTO_FIXES; round++) {
      const next = alert(`error ${'abc'[round]}`);
      expect(shouldAutoFix({ alert: next, chatMode: 'build', busy: false, state })).toBe(true);
      state = recordAutoFix(state, next);
    }

    expect(shouldAutoFix({ alert: alert('new'), chatMode: 'build', busy: false, state })).toBe(false);
  });

  it('keeps fixing a repeated error, telling the AI the last fix did not work (line numbers ignored)', () => {
    let state = recordAutoFix(EMPTY_AUTO_FIX, alert('Cannot read x at 10'));
    state = recordAutoFix(state, alert('Cannot read x at 12'));
    expect(shouldAutoFix({ alert: alert('Cannot read x'), chatMode: 'build', busy: false, state })).toBe(true);
    expect(autoFixMessage(alert('Cannot read x at 12'), 2, state)).toContain('The previous fix did not work');
    expect(
      autoFixMessage(alert('Cannot read x'), 1, recordAutoFix(EMPTY_AUTO_FIX, alert('Cannot read x'))),
    ).not.toContain('previous fix');
  });

  it('writes a fix request with the error', () => {
    const message = autoFixMessage(alert('npm ERR! missing script', 'terminal'), 2);
    expect(message).toContain(`Auto-fix 2/${MAX_AUTO_FIXES}`);
    expect(message).toContain('```sh');
    expect(message).toContain('npm ERR! missing script');
  });
});
