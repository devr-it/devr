import { useStore } from '@nanostores/react';
import { useEffect, useRef, useState } from 'react';
import { workbenchStore, type WorkbenchViewType } from '~/lib/stores/workspace/workbench';

/*
 * Which tab the app panel shows, and which panes have been opened at least
 * once (heavy panes mount on first visit and then stay, so switching back is
 * instant and keeps their state).
 *
 * The panel moves to Preview by itself once, when the app first starts
 * serving, unless the person has picked a tab of their own.
 */
export function useWorkbenchView() {
  const selected = useStore(workbenchStore.currentView);
  const userChoice = useStore(workbenchStore.userSelectedView);
  const previews = useStore(workbenchStore.previews);
  const hasPreview = previews.length > 0;

  const hadPreview = useRef(hasPreview);

  useEffect(() => {
    const appeared = hasPreview && !hadPreview.current;
    hadPreview.current = hasPreview;

    if (appeared && !userChoice) {
      workbenchStore.currentView.set('preview');
    }
  }, [hasPreview, userChoice]);

  const [visited, setVisited] = useState<ReadonlySet<WorkbenchViewType>>(() => new Set(['code']));

  useEffect(() => {
    setVisited((seen) => (seen.has(selected) ? seen : new Set([...seen, selected])));
  }, [selected]);

  const select = (view: WorkbenchViewType) => workbenchStore.selectWorkbenchView(view, { userInitiated: true });

  return { selected, select, visited };
}
