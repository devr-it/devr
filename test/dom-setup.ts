import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

/*
 * Browser pieces jsdom leaves out, filled in just enough for components to
 * mount. Runs after node-setup.ts, only in the dom environment.
 */

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

/* Animation frames run as soon as the event loop is free. */
globalThis.requestAnimationFrame = (callback: FrameRequestCallback) =>
  setTimeout(() => callback(performance.now()), 0) as unknown as number;
globalThis.cancelAnimationFrame = (handle: number) => clearTimeout(handle);

for (const name of ['ResizeObserver', 'IntersectionObserver', 'PerformanceObserver'] as const) {
  if (!(name in globalThis)) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value: class {
        observe = () => undefined;
        unobserve = () => undefined;
        disconnect = () => undefined;
        takeRecords() {
          return [];
        }
      },
    });
  }
}

/* The code highlighter reads its grammar with Blob.stream(), which jsdom lacks; a Response can stream any Blob. */
Blob.prototype.stream ??= function streamThroughResponse(this: Blob) {
  return new Response(this).body as ReturnType<Blob['stream']>;
};

/*
 * Stands in for the highlight worker: each request is answered on the next
 * tick with the code escaped into a plain <pre>, so components that highlight
 * off the main thread still render. Listeners and `onmessage` both hear it.
 */
class HighlightWorkerStub extends EventTarget {
  onmessage: Worker['onmessage'] = null;

  constructor(readonly url: string | URL) {
    super();
  }

  postMessage(request?: { id?: unknown; code?: string; language?: string }) {
    const escaped = document.createElement('code');
    escaped.textContent = request?.code ?? '';

    const html = `<pre class="shiki language-${request?.language ?? 'text'}">${escaped.outerHTML}</pre>`;

    setTimeout(() => {
      const reply = new MessageEvent('message', { data: { id: request?.id, html } });
      this.onmessage?.call(this as unknown as Worker, reply);
      this.dispatchEvent(reply);
    }, 0);
  }

  terminate = () => undefined;
}

vi.stubGlobal('Worker', HighlightWorkerStub);
