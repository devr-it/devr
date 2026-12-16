import type { WebContainer } from '@webcontainer/api';

/*
 * Containers that have run a process or taken a write. Once marked, a
 * container stays marked. Hot reload hands the same set to the new module so
 * the record survives code edits during development.
 */
const touched: WeakSet<WebContainer> = import.meta.hot?.data?.usedWorkspaces ?? new WeakSet<WebContainer>();

if (import.meta.hot?.data) {
  import.meta.hot.data.usedWorkspaces = touched;
}

export const markWorkspaceUsed = (container: WebContainer): void => {
  touched.add(container);
};

export const hasUsedWorkspace = (container: WebContainer): boolean => touched.has(container);
