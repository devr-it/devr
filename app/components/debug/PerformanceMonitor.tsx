import { useEffect, useState } from 'react';
import { performanceMonitor } from '~/lib/performance/metrics';

const REFRESH_MS = 1000;
const isToggleKey = (e: KeyboardEvent) => e.ctrlKey && e.shiftKey && e.key === 'P';

/*
 * Developer overlay with the live timing report. Ctrl+Shift+P opens and closes
 * it; while open the report refreshes every second. Production builds never
 * render it. The same report is on window.__DEVR_PERFORMANCE__ in the console.
 */
export function PerformanceMonitor() {
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState('');

  useEffect(() => {
    if (import.meta.env.PROD) {
      return undefined;
    }

    const onKey = (e: KeyboardEvent) => {
      if (isToggleKey(e)) {
        setOpen((was) => !was);
      }
    };

    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const refresh = () => setReport(performanceMonitor.generateReport());
    refresh();

    const timer = setInterval(refresh, REFRESH_MS);

    return () => clearInterval(timer);
  }, [open]);

  if (import.meta.env.PROD || !open) {
    return null;
  }

  return (
    <div
      style={{ fontSize: '12px', fontFamily: 'monospace' }}
      className="z-50 fixed right-4 bottom-4 p-4 max-w-lg max-h-96 overflow-auto rounded-lg shadow-lg border border-devr-elements-borderColor bg-devr-elements-background-depth-3"
    >
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-devr-elements-textPrimary font-bold">Performance Metrics</h3>
        <button
          aria-label="Close performance metrics"
          onClick={() => setOpen(false)}
          className="hover:text-devr-elements-textPrimary text-devr-elements-textSecondary"
        >
          ✕
        </button>
      </div>
      <pre className="whitespace-pre-wrap text-devr-elements-textSecondary">{report}</pre>
      <div className="text-xs mt-2 text-devr-elements-textTertiary">
        {'Ctrl+Shift+P shows or hides this • console: window.__DEVR_PERFORMANCE__'}
      </div>
    </div>
  );
}
