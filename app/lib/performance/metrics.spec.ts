// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { journeys, observeWebVitals, performanceMonitor } from './metrics';

afterEach(() => {
  performanceMonitor.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('performanceMonitor', () => {
  it('records a journey from start to end once', () => {
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValue(100);
    performanceMonitor.markStart('build');
    performanceMonitor.markStart('build', 'halfway');
    now.mockReturnValue(350);

    expect(performanceMonitor.markEnd('build', 'done', { files: 3 })).toBe(250);
    expect(performanceMonitor.markEnd('build', 'done')).toBeNull();
    expect(performanceMonitor.getMetrics()).toEqual([
      expect.objectContaining({ name: 'build:done', duration: 250, metadata: { files: 3 } }),
    ]);
  });

  it('measures app launch from the start of the page', () => {
    vi.spyOn(performance, 'now').mockReturnValue(1200);
    journeys.appLaunch.start();
    journeys.appLaunch.reactHydrated();

    expect(journeys.appLaunch.interactive()).toBe(1200);
    expect(journeys.appLaunch.interactive()).toBeNull();
    expect(performanceMonitor.generateReport()).toContain('app-launch:\n  Count: 1');
  });

  it('copies metrics out and clears them', () => {
    performanceMonitor.recordMetric('x:y', 1);
    performanceMonitor.getMetrics().pop();
    expect(performanceMonitor.getMetrics()).toHaveLength(1);
    performanceMonitor.clear();
    expect(performanceMonitor.getMetrics()).toEqual([]);
  });

  it('exposes itself for the console', () => {
    expect((window as any).__DEVR_PERFORMANCE__.monitor).toBe(performanceMonitor);
  });
});

describe('observeWebVitals', () => {
  it('does nothing where PerformanceObserver is missing', () => {
    vi.stubGlobal('PerformanceObserver', undefined);
    expect(() => observeWebVitals()).not.toThrow();
  });

  it('records layout shift totals, the latest paint and input delay', () => {
    const callbacks = new Map<string, (list: { getEntries: () => unknown[] }) => void>();

    class FakeObserver {
      static supportedEntryTypes = ['layout-shift', 'largest-contentful-paint', 'first-input'];
      constructor(private readonly _callback: (list: { getEntries: () => unknown[] }) => void) {}
      observe({ type }: { type: string }) {
        callbacks.set(type, this._callback);
      }
    }

    vi.stubGlobal('PerformanceObserver', FakeObserver);
    observeWebVitals();

    callbacks.get('layout-shift')!({
      getEntries: () => [{ value: 0.1 }, { value: 5, hadRecentInput: true }, { value: 0.2 }],
    });
    callbacks.get('largest-contentful-paint')!({ getEntries: () => [{ startTime: 10 }, { startTime: 40 }] });
    callbacks.get('first-input')!({ getEntries: () => [{ startTime: 5, processingStart: 12 }] });

    const recorded = performanceMonitor.getMetrics().map(({ name, duration }) => [name, Number(duration.toFixed(2))]);

    expect(recorded).toEqual([
      ['web-vitals:cls', 0.1],
      ['web-vitals:cls', 0.3],
      ['web-vitals:lcp', 40],
      ['web-vitals:fid', 7],
    ]);
  });
});
