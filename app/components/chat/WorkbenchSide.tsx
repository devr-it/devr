import { useStore } from '@nanostores/react';
import { computed } from 'nanostores';
import { lazy, Suspense, useState, type ComponentProps } from 'react';
import { ClientOnly } from 'remix-utils/client-only';
import { WorkbenchReopenButton } from '~/components/workbench/WorkbenchReopenButton';
import { workbenchStore } from '~/lib/stores/workspace/workbench';

/* When the workbench sits beside the chat, and the button that brings it back. */

const Workbench = lazy(() => import('~/components/workbench/Workbench.client').then((m) => ({ default: m.Workbench })));

/** Something to show yet: files, or an artifact on its way. */
const workbenchFilled = computed([workbenchStore.artifacts, workbenchStore.files], (...maps) =>
  maps.some((map) => Object.keys(map).length > 0),
);

interface Placement {
  started: boolean;
  visible: boolean;

  /** Opened from storage: the conversation comes first, the workbench joins once it has content or is asked for. */
  reopened: boolean;
}

export function useWorkbenchSide({ started, visible, reopened }: Placement) {
  const shown = useStore(workbenchStore.showWorkbench);
  const filled = useStore(workbenchFilled);
  const [requested, setRequested] = useState(false);

  const allowed = !reopened || requested || filled || !visible;
  const hidden = !(shown && allowed);

  const bringBack = () => {
    setRequested(true);
    workbenchStore.showWorkbench.set(true);
  };

  const reopenButton = started && visible && hidden ? <WorkbenchReopenButton onClick={bringBack} /> : null;

  return { allowed, reopenButton };
}

/** The workbench, fetched on first use and drawn in the browser only. */
export function WorkbenchPane(props: ComponentProps<typeof Workbench>) {
  return (
    <ClientOnly>
      {() => (
        <Suspense fallback={null}>
          <Workbench {...props} />
        </Suspense>
      )}
    </ClientOnly>
  );
}
