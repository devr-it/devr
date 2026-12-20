import { useStore } from '@nanostores/react';
import { canEditProject, projectAccess, sharedSandbox } from '~/lib/stores/collab';

/*
 * Whether the person may change the open project (edit access or more). Viewers see the
 * project as it is: no composer, a read-only editor, and none of the controls that would
 * only end in "you can view this project but not change it". The server checks every change.
 */

/** True unless the open project was shared with the person to view only. */
export function useCanEdit(): boolean {
  return canEditProject(useStore(projectAccess));
}

/** May run things in the project: editors, and viewers whose copy runs in their own browser. */
export function useCanRun(): boolean {
  const canEdit = useCanEdit();
  const shared = useStore(sharedSandbox);

  return canEdit || !shared;
}

/** Who to ask for edit access to the open project, when known. */
export function useProjectOwnerName(): string | undefined {
  return useStore(projectAccess)?.ownerName;
}
