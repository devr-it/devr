import { describe, expect, it } from 'vitest';
import { hasSeenTour, markTourSeen, resetTour, STARTER_IDEAS, TOUR_STEPS, tourStorageKey } from './onboarding';

function memoryStorage() {
  const map = new Map<string, string>();

  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

describe('first-project onboarding', () => {
  it('offers six distinct starter ideas, each with a full prompt', () => {
    expect(STARTER_IDEAS).toHaveLength(6);
    expect(new Set(STARTER_IDEAS.map((idea) => idea.id)).size).toBe(6);

    for (const idea of STARTER_IDEAS) {
      expect(idea.icon).toMatch(/^i-ph:/);
      expect(idea.prompt.length).toBeGreaterThan(80);
      expect(idea.title.length).toBeLessThan(24);
    }
  });

  it('has a three-step tour', () => {
    expect(TOUR_STEPS).toHaveLength(3);
  });

  it('remembers the tour per person', () => {
    const storage = memoryStorage();

    expect(hasSeenTour(storage, 'ada@example.com')).toBe(false);
    markTourSeen(storage, 'Ada@Example.com ');
    expect(hasSeenTour(storage, 'ada@example.com')).toBe(true);
    expect(hasSeenTour(storage, 'grace@example.com')).toBe(false);
    expect(tourStorageKey('ADA@example.com')).toBe(tourStorageKey('ada@example.com'));

    resetTour(storage, 'ada@example.com');
    expect(hasSeenTour(storage, 'ada@example.com')).toBe(false);
  });

  it('does not show the tour when storage is blocked', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => undefined,
    };

    expect(hasSeenTour(blocked, 'ada@example.com')).toBe(true);
    expect(() => markTourSeen(blocked, 'ada@example.com')).not.toThrow();
  });
});
