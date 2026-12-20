import { searchWithRipgrep, type RipgrepOptions } from './ripgrep';

// Each browser search owns one worker. Termination handles cancellation.
self.addEventListener(
  'message',
  async ({ data }: MessageEvent<Omit<RipgrepOptions, 'signal'>>) => {
    try {
      const result = await searchWithRipgrep(data);
      postMessage({ success: true, result });
    } catch (reason) {
      postMessage({ success: false, error: reason instanceof Error ? reason.message : String(reason) });
    }
  },
  { once: true },
);
