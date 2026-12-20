import type { ProjectRuntime } from '~/lib/devr-runtime/types';
import { WORK_DIR_NAME } from '~/utils/constants';

/*
 * Community edition: when this server has no sandbox runner, projects run in the in-browser
 * runtime instead (@webcontainer/api). Devr Cloud's copy of this module is `null`, so its build
 * never contains or starts it. See app/lib/project-runtime/index.ts.
 */
export const bootInBrowserRuntime: (() => Promise<ProjectRuntime>) | null = async () => {
  const { WebContainer: inBrowser } = await import('@webcontainer/api');

  // forwardPreviewErrors: errors thrown inside preview iframes reach 'preview-message'.
  const runtime = await inBrowser.boot({
    coep: 'credentialless',
    workdirName: WORK_DIR_NAME,
    forwardPreviewErrors: true,
  });

  return runtime as unknown as ProjectRuntime;
};
