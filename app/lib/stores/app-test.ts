import { atom } from 'nanostores';
import type { AppTestState } from '~/lib/team/app-test';

/*
 * The latest app test. runAppTest() asks the preview (Preview.tsx) to start the
 * in-page tester; Preview reports progress and the result back into this atom.
 */

export const appTest = atom<AppTestState>({ status: 'idle' });

export const RUN_APP_TEST_EVENT = 'devr:test-app';

const TIMEOUT_MS = 60_000;

let timer: ReturnType<typeof setTimeout> | undefined;

export function runAppTest() {
  if (appTest.get().status === 'running') {
    return;
  }

  appTest.set({ status: 'running', pages: 0, startedAt: Date.now() });
  window.dispatchEvent(new Event(RUN_APP_TEST_EVENT));

  clearTimeout(timer);
  timer = setTimeout(() => {
    if (appTest.get().status === 'running') {
      appTest.set({ status: 'unavailable', reason: 'The test did not finish. Open the preview and try again.' });
    }
  }, TIMEOUT_MS);
}

export function finishAppTest(state: AppTestState) {
  clearTimeout(timer);
  appTest.set(state);
}

/** Runs the test once the preview is serving (waits up to 30 seconds for it). */
export function scheduleAppTest(hasPreview: () => boolean = defaultHasPreview) {
  let tries = 0;

  const attempt = () => {
    if (hasPreview()) {
      setTimeout(runAppTest, 3000);
    } else if (++tries < 30) {
      setTimeout(attempt, 1000);
    }
  };

  attempt();
}

function defaultHasPreview() {
  return document.querySelector('iframe[title="preview"][src]') !== null;
}
