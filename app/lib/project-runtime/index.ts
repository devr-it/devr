import { bootInBrowserRuntime } from '@devr/cloud/browser-runtime';
import { atom } from 'nanostores';
import { inBrowserProblem, type RuntimeProblem } from './availability';
import { afterHydration } from './hydration';
import type { ProjectRuntime } from '~/lib/devr-runtime/types';
import { withStudioOrigin } from '~/lib/team/qa-protocol';
import { cleanStackTrace as tidyStack } from '~/utils/stacktrace';

/*
 * The one project runtime for this page, booted after hydration: the project's Devr Sandbox
 * when the server has a sandbox runner and someone is signed in; otherwise, in the Community
 * edition, the in-browser runtime. When neither can run (Devr Cloud signed out, plain http, a
 * failed start), `runtimeUnavailable` holds why and the preview explains it. The server sends the
 * headers the in-browser runtime needs by the same rule (.server/project-runtime-choice.ts). Both values survive hot reloads so a code edit does not
 * boot a second one.
 */

const kept = import.meta.hot?.data as
  { runtimeState?: { loaded: boolean }; runtime?: Promise<ProjectRuntime> } | undefined;

/** `loaded` flips to true once the runtime is up and the preview script is installed. */
export const projectRuntimeState: { loaded: boolean } = kept?.runtimeState ?? { loaded: false };

/** Never settles during server rendering. */
export let projectRuntime: Promise<ProjectRuntime> = new Promise<ProjectRuntime>(() => undefined);

const PREVIEW_FAILURES: Record<string, string> = {
  PREVIEW_UNCAUGHT_EXCEPTION: 'Uncaught Exception',
  PREVIEW_UNHANDLED_REJECTION: 'Unhandled Promise Rejection',
};

/** Why this page has no project runtime, once that is known. */
export const runtimeUnavailable = atom<RuntimeProblem | null>(null);

/** Nothing to run in: callers keep waiting rather than failing one by one. */
function unavailable(problem: RuntimeProblem): Promise<ProjectRuntime> {
  runtimeUnavailable.set(problem);

  return new Promise<ProjectRuntime>(() => undefined);
}

async function startRuntime(): Promise<ProjectRuntime> {
  await afterHydration();

  const sandbox = await import('~/lib/devr-runtime/boot');

  if (await sandbox.sandboxesEnabled()) {
    return sandbox.bootDevrRuntime();
  }

  // Community edition without a sandbox runner: the in-browser runtime. Devr Cloud has none.
  if (!bootInBrowserRuntime) {
    return unavailable('none');
  }

  // Off an isolated page it would never finish starting, so it is not started.
  const problem = inBrowserProblem(window);

  return problem ? unavailable(problem) : bootInBrowserRuntime();
}

async function prepare(runtime: ProjectRuntime): Promise<ProjectRuntime> {
  const { workbenchStore: workbench } = await import('~/lib/stores/workspace/workbench');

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

  Object.assign(projectRuntimeState, { loaded: true });

  return runtime;
}

const inBrowser = !import.meta.env.SSR;

if (inBrowser) {
  projectRuntime =
    kept?.runtime ??
    startRuntime()
      .then(prepare)
      .catch((error: unknown) => {
        runtimeUnavailable.set('failed');
        throw error;
      });
}

const hotData = import.meta.hot?.data;

if (hotData) {
  hotData.runtimeState = projectRuntimeState;

  if (inBrowser) {
    hotData.runtime = projectRuntime;
  }
}
