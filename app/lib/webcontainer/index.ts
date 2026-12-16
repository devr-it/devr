import { WebContainer as BrowserRuntime } from '@webcontainer/api';

type WebContainer = BrowserRuntime;
import { afterHydration } from './hydration';
import { withStudioOrigin } from '~/lib/team/qa-protocol';
import { WORK_DIR_NAME as workdirName } from '~/utils/constants';
import { cleanStackTrace as tidyStack } from '~/utils/stacktrace';

/*
 * The one project runtime for this page. It boots after hydration: a Devr
 * Sandbox when the server offers them, otherwise the in-browser runtime.
 * Both values survive hot reloads so a code edit does not boot a second one.
 */

const kept = import.meta.hot?.data as
  { runtimeState?: { loaded: boolean }; runtime?: Promise<WebContainer> } | undefined;

/** `loaded` flips to true once the runtime is up and the preview script is installed. */
export const webcontainerContext: { loaded: boolean } = kept?.runtimeState ?? { loaded: false };

/** Never settles during server rendering. */
export let webcontainer: Promise<WebContainer> = new Promise<WebContainer>(() => undefined);

const PREVIEW_FAILURES: Record<string, string> = {
  PREVIEW_UNCAUGHT_EXCEPTION: 'Uncaught Exception',
  PREVIEW_UNHANDLED_REJECTION: 'Unhandled Promise Rejection',
};

async function startRuntime(): Promise<WebContainer> {
  await afterHydration();

  const sandbox = await import('~/lib/devr-runtime/boot');

  if (await sandbox.sandboxesEnabled()) {
    return (await sandbox.bootDevrRuntime()) as unknown as WebContainer;
  }

  // forwardPreviewErrors: errors thrown inside preview iframes reach 'preview-message'.
  return BrowserRuntime.boot({ coep: 'credentialless', workdirName, forwardPreviewErrors: true });
}

async function prepare(runtime: WebContainer): Promise<WebContainer> {
  const { workbenchStore: workbench } = await import('~/lib/stores/workbench');

  // Injected into every preview; its QA agent only talks to this origin (see app/lib/team/qa-protocol.ts).
  const script = await (await fetch('/inspector-script.js')).text();
  await runtime.setPreviewScript(withStudioOrigin(script, window.location.origin));

  runtime.on('preview-message', (raw) => {
    const message = raw as { type: string; [field: string]: any };
    console.log('Preview said:', message);

    const title = PREVIEW_FAILURES[message.type];

    if (!title) {
      return;
    }

    const where = `${message.pathname}${message.search}${message.hash}`;
    const stack = tidyStack(message.stack || '');

    workbench.actionAlert.set({
      type: 'preview',
      title,
      description: message.message ?? 'Unknown error',
      content: `Error occurred at ${where}\nPort: ${message.port}\n\nStack trace:\n${stack}`,
      source: 'preview',
    });
  });

  Object.assign(webcontainerContext, { loaded: true });

  return runtime;
}

const inBrowser = !import.meta.env.SSR;

if (inBrowser) {
  webcontainer = kept?.runtime ?? startRuntime().then(prepare);
}

const hotData = import.meta.hot?.data;

if (hotData) {
  hotData.runtimeState = webcontainerContext;

  if (inBrowser) {
    hotData.runtime = webcontainer;
  }
}
