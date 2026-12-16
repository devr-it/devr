import type { ProjectRuntime } from '~/lib/devr-runtime/types';

/*
 * Containers that have run a process or taken a write. Once marked, a
 * container stays marked. Hot reload hands the same set to the new module so
 * the record survives code edits during development.
 */
const touched: WeakSet<ProjectRuntime> = import.meta.hot?.data?.usedWorkspaces ?? new WeakSet<ProjectRuntime>();

if (import.meta.hot?.data) {
  import.meta.hot.data.usedWorkspaces = touched;
}

export const markWorkspaceUsed = (container: ProjectRuntime): void => {
  touched.add(container);
};

export const hasUsedWorkspace = (container: ProjectRuntime): boolean => touched.has(container);
