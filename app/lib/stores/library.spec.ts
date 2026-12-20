import { beforeEach, describe, expect, it } from 'vitest';
import { projectSelection, resetProjectSelection, summon, summons, takeLibrarySelection } from './library';

describe('library selection', () => {
  beforeEach(() => resetProjectSelection());

  it('uses the project selection when nothing is summoned', () => {
    projectSelection.set({ designId: 'd1', skillIds: ['s1'] });
    expect(takeLibrarySelection()).toEqual({ designId: 'd1', skillIds: ['s1'] });
  });

  it('applies summons to one message only', () => {
    projectSelection.set({ designId: 'd1', skillIds: ['s1'] });
    summon({ id: 'd2', kind: 'design' });
    summon({ id: 's2', kind: 'skill' });
    summon({ id: 's1', kind: 'skill' });

    expect(takeLibrarySelection()).toEqual({ designId: 'd2', skillIds: ['s1', 's2'] });
    expect(summons.get()).toEqual({ designId: null, skillIds: [] });
    expect(takeLibrarySelection()).toEqual({ designId: 'd1', skillIds: ['s1'] });
  });
});
