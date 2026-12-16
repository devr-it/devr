import { describe, expect, it } from 'vitest';
import { implementAction } from './plan-approval';

describe('implementAction', () => {
  it('reads the build action whatever the attribute order', () => {
    expect(
      implementAction(
        'Plan…<devr-quick-actions><devr-quick-action message="Build the roadmap app" type="implement">Build it</devr-quick-action></devr-quick-actions>',
      ),
    ).toEqual({ message: 'Build the roadmap app', auto: false });
  });

  it('marks approvals the AI recognised', () => {
    expect(
      implementAction(
        'Building it now.<devr-quick-action type="implement" auto="true" message="Build it">Build it</devr-quick-action>',
      ),
    ).toEqual({ message: 'Build it', auto: true });
    expect(implementAction('<devr-quick-action type="message" message="x">X</devr-quick-action>')).toBeNull();
  });
});
