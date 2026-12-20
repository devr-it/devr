import { useStore as useAtom } from '@nanostores/react';
import {
  Content as MenuList,
  Item as MenuEntry,
  Root as MenuRoot,
  Trigger as MenuButton,
} from '@radix-ui/react-dropdown-menu';
import { useState as useFlag } from 'react';
import { useNavigate as useGoTo } from 'react-router';
import { toast as notify } from 'react-toastify';
import { menuActions, projectIdFromPath, type MenuActionId } from './workbench-model';
import { ActivityPanel } from '~/components/workbench/ActivityPanel';
import { openFolderFromComputer, saveProjectToComputer } from '~/lib/desktop/actions';
import { rememberedFolder } from '~/lib/desktop/folders';
import { useDevrDesktop } from '~/lib/desktop/useDevrDesktop';
import { chatId as currentProject } from '~/lib/persistence/history/useChatHistory';
import { streamingState as replyStreaming } from '~/lib/stores/conversation/streaming';
import { workbenchStore as workbench } from '~/lib/stores/workspace/workbench';
import { classNames as cx } from '~/utils/classNames';

export type ExportChat = (id?: string, format?: 'json' | 'markdown') => void;

const ICON_BUTTON =
  'flex h-8 w-8 items-center justify-center rounded-[9px] bg-transparent text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-2 hover:text-devr-elements-textPrimary';

/** The ⋯ menu in the app panel: save or download the code, export the chat, see activity. */
export function WorkbenchMenu({ exportChat }: { exportChat?: ExportChat }) {
  const desktop = useDevrDesktop();
  const goTo = useGoTo();
  const projectId = useAtom(currentProject);
  const streaming = useAtom(replyStreaming);
  const [menuShown, showMenu] = useFlag(false);
  const [saving, setSaving] = useFlag(false);
  const [syncing, setSyncing] = useFlag(false);
  const [activityOpen, setActivityOpen] = useFlag(false);

  // The remembered folder lives outside React, so it is read again each time the menu opens.
  const folder =
    desktop && menuShown ? rememberedFolder([projectId, projectIdFromPath(window.location.pathname)]) : null;

  const save = async (chooseAnother: boolean) => {
    setSaving(true);

    try {
      await saveProjectToComputer({ chooseAnother });
    } finally {
      setSaving(false);
    }
  };

  const syncToFolder = async () => {
    setSyncing(true);

    try {
      await workbench.syncFiles(await window.showDirectoryPicker());
      notify.success('Folder is up to date with the project');
    } catch (problem) {
      // Closing the folder picker is not a failure.
      const cancelled = (problem as { name?: string } | null)?.name === 'AbortError';

      if (!cancelled) {
        console.error('Folder sync failed:', problem);
        notify.error('Could not copy the files to that folder');
      }
    } finally {
      setSyncing(false);
    }
  };

  const run: Record<MenuActionId, () => void> = {
    'save-to-computer': () => void save(false),
    'save-elsewhere': () => void save(true),
    'open-folder': () => void openFolderFromComputer(goTo),
    'download-zip': () => void workbench.downloadZip(),
    'export-markdown': () => exportChat?.(undefined, 'markdown'),
    'backup-chat': () => exportChat?.(),
    activity: () => setActivityOpen(true),
    'sync-folder': () => void syncToFolder(),
  };

  const actions = menuActions({
    desktop: Boolean(desktop),
    folderName: folder?.name ?? null,
    saving,
    syncing,
    streaming,
    hasProject: Boolean(projectId),
  });

  return (
    <>
      <MenuRoot onOpenChange={showMenu}>
        <MenuButton asChild>
          <button type="button" aria-label="More actions" className={ICON_BUTTON}>
            <span className="i-ph:dots-three-bold text-[18px]" />
          </button>
        </MenuButton>
        <MenuList
          sideOffset={6}
          align="end"
          className="z-[250] min-w-[220px] rounded-[14px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-1 shadow-[var(--studio-shadow-lg)]"
        >
          {actions.map(({ id, icon, label, disabled }) => (
            <MenuEntry
              key={id}
              onSelect={run[id]}
              disabled={disabled}
              className="flex cursor-pointer items-center gap-2.5 rounded-[10px] px-3 py-2 text-[13px] text-devr-elements-textPrimary outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-devr-elements-background-depth-2"
            >
              <span className={cx(icon, 'text-[16px] text-devr-elements-textSecondary')} />
              {label}
            </MenuEntry>
          ))}
        </MenuList>
      </MenuRoot>
      {activityOpen && projectId ? <ActivityPanel project={projectId} onClose={() => setActivityOpen(false)} /> : null}
    </>
  );
}
