import { useEffect, useRef, type RefObject } from 'react';
import { blankPageAlert } from './preview-model';
import { appTest, finishAppTest, RUN_APP_TEST_EVENT } from '~/lib/stores/app-test';
import { workbenchStore } from '~/lib/stores/workbench';
import { appTestAlert, isAppTestResult, summarizeAppTest } from '~/lib/team/app-test';

/*
 * The conversation between the Studio and the app in the preview frame:
 *   - the app tester starts inside the page and reports progress and a result;
 *   - the page reports when it loaded but drew nothing, so the chat can say why.
 * Only messages from the preview's own window are trusted.
 */
export function usePreviewMessages(frame: RefObject<HTMLIFrameElement | null>, building: boolean) {
  const buildingNow = useRef(building);
  buildingNow.current = building;

  useEffect(() => {
    const startTest = () => {
      const target = frame.current?.contentWindow;

      if (!target) {
        finishAppTest({ status: 'unavailable', reason: 'The preview is not running yet.' });
        return;
      }

      target.postMessage({ type: 'DEVR_TEST_RUN' }, '*');
    };

    const receive = (event: MessageEvent) => {
      const own = frame.current?.contentWindow;

      if (!own || event.source !== own) {
        return;
      }

      const data = event.data as { type?: unknown; path?: unknown; problems?: unknown; pages?: unknown } | null;

      switch (data?.type) {
        case 'DEVR_TEST_PROGRESS': {
          const state = appTest.get();

          if (state.status === 'running') {
            appTest.set({ ...state, pages: Number(data.pages) || 0 });
          }

          break;
        }
        case 'DEVR_TEST_RESULT': {
          if (!isAppTestResult(data)) {
            break;
          }

          const result = { pages: data.pages, clicks: data.clicks, forms: data.forms, problems: data.problems };
          const passed = summarizeAppTest(result).passed;

          finishAppTest({ status: passed ? 'passed' : 'failed', result, finishedAt: Date.now() });

          if (!passed) {
            workbenchStore.actionAlert.set(appTestAlert(result));
          }

          break;
        }
        case 'DEVR_BLANK_PAGE': {
          const alert = blankPageAlert(data, {
            building: buildingNow.current,
            current: workbenchStore.actionAlert.get(),
          });

          if (alert) {
            workbenchStore.actionAlert.set(alert);
          }

          break;
        }
        default:
          break;
      }
    };

    window.addEventListener(RUN_APP_TEST_EVENT, startTest);
    window.addEventListener('message', receive);

    return () => {
      window.removeEventListener(RUN_APP_TEST_EVENT, startTest);
      window.removeEventListener('message', receive);
    };
  }, [frame]);
}
