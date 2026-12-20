import { describe, expect, it } from 'vitest';
import { tabIndexForKey } from './tabs-logic';

describe('tabIndexForKey', () => {
  it('moves with the arrow keys and wraps around', () => {
    expect(tabIndexForKey('ArrowRight', 0, 4)).toBe(1);
    expect(tabIndexForKey('ArrowRight', 3, 4)).toBe(0);
    expect(tabIndexForKey('ArrowLeft', 0, 4)).toBe(3);
    expect(tabIndexForKey('ArrowDown', 1, 4)).toBe(2);
    expect(tabIndexForKey('ArrowUp', 1, 4)).toBe(0);
  });

  it('jumps to the ends with Home and End', () => {
    expect(tabIndexForKey('Home', 2, 4)).toBe(0);
    expect(tabIndexForKey('End', 0, 4)).toBe(3);
  });

  it('ignores other keys and empty lists', () => {
    expect(tabIndexForKey('Enter', 1, 4)).toBeNull();
    expect(tabIndexForKey('a', 1, 4)).toBeNull();
    expect(tabIndexForKey('ArrowRight', 0, 0)).toBeNull();
  });
});
