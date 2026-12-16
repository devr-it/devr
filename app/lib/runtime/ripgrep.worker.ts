import { searchWithRipgrep, type RipgrepOptions } from './ripgrep';

/* Runs one search off the main thread and posts back either the hits or the failure text. */
addEventListener('message', (event: MessageEvent<RipgrepOptions>) => {
  searchWithRipgrep(event.data).then(
    (result) => postMessage({ success: true, result }),
    (failure: unknown) =>
      postMessage({ success: false, error: failure instanceof Error ? failure.message : String(failure) }),
  );
});
