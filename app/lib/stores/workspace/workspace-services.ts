import { EditorStore as Documents } from './editor';
import { FilesStore as ProjectFiles } from './files';
import type { ProjectRuntime } from '~/lib/devr-runtime/types';
import { projectRuntime as runtimeReady, projectRuntimeState as runtimeStatus } from '~/lib/project-runtime';
import { ActionRunner as Runner } from '~/lib/runtime/execution/action-runner';
import { PreviewsStore as Previews } from '~/lib/stores/preview/previews';
import { clearMobilePreview } from '~/lib/stores/preview/qrCodeStore';
import { TerminalStore as Terminals } from '~/lib/stores/terminal/terminal';
import type { ActionAlert } from '~/types/actions';

export interface WorkspaceEnvironment {
  runtime(): Promise<ProjectRuntime>;
  loaded(): boolean;
  clearMobilePreview(): void;
}

const browserEnvironment: WorkspaceEnvironment = {
  runtime: () => runtimeReady,
  loaded: () => runtimeStatus.loaded,
  clearMobilePreview,
};

/** One owner for runtime-backed resources. Creating a second workspace never rebinds the first. */
export function createWorkspaceServices(environment: WorkspaceEnvironment = browserEnvironment) {
  const runtime = environment.runtime();
  const files = new ProjectFiles(runtime);
  const documents = new Documents(files);
  const terminals = new Terminals(runtime);
  const previews = new Previews(runtime);

  return {
    files,
    documents,
    terminals,
    previews,
    createRunner(alert: (value: ActionAlert) => void) {
      return new Runner(runtime, () => terminals.devrTerminal, alert);
    },
    async readBytes(path: string) {
      if (!environment.loaded()) {
        return undefined;
      }

      const bytes: unknown = await (await runtime).fs.readFile(path);

      return bytes instanceof Uint8Array ? bytes : undefined;
    },
    async workdir() {
      return (await runtime).workdir;
    },
    clearPreviews() {
      previews.reset();
      environment.clearMobilePreview();
    },
    clearFiles() {
      return files.reset({ clearContainer: environment.loaded(), skipUnusedWorkspace: true });
    },
  };
}

export type WorkspaceServices = ReturnType<typeof createWorkspaceServices>;
