import { toast } from 'react-toastify';
import {
  batchesForWrite,
  filesForImport,
  finderName,
  forgetFolder,
  getDesktop,
  IMPORT_MAX_FILES,
  importSummary,
  isLostFolderError,
  projectFilesForDisk,
  rememberedFolder,
  rememberFolder,
  saveSummary,
} from './folders';

/*
 * The two desktop actions, shared by the new-project area, the workbench "…"
 * menu and the command palette (⌘K). Heavy modules load on first use so the
 * palette stays light on every page.
 */

type Navigate = (to: string) => void;

const errorText = (error: unknown) =>
  error instanceof Error && error.message ? error.message : 'Something went wrong. Try again.';

/** Ids of the project on screen: its record id and the id in the address. */
async function currentProjectKeys(): Promise<string[]> {
  const { chatId } = await import('~/lib/persistence/history/useChatHistory');
  const fromPath = window.location.pathname.match(/^\/chat\/([^/?#]+)/)?.[1];

  return [chatId.get(), fromPath ? decodeURIComponent(fromPath) : undefined].filter((key): key is string =>
    Boolean(key),
  );
}

export async function openFolderFromComputer(navigate: Navigate): Promise<void> {
  const desktop = getDesktop();

  if (!desktop) {
    return;
  }

  let folder: DevrDesktopFolder | null;

  try {
    folder = await desktop.pickFolder();
  } catch (error) {
    toast.error(errorText(error));
    return;
  }

  if (!folder) {
    return; // cancelled
  }

  const progress = toast.loading(`Opening “${folder.name}”…`);

  try {
    const result = await desktop.readFolder(folder.id);
    const name = result.name || folder.name;
    const picked = filesForImport(result);

    if (picked.files.length === 0) {
      toast.error(`“${name}” has no files Devr can open. Pick a folder with your app’s code.`);
      return;
    }

    if (picked.files.length > IMPORT_MAX_FILES) {
      toast.error(
        `“${name}” has ${picked.files.length.toLocaleString()} files. Devr can open up to ${IMPORT_MAX_FILES.toLocaleString()}; pick a smaller folder.`,
      );
      return;
    }

    const [{ createChatFromFileContents }, persistence, { createChatFromMessages }] = await Promise.all([
      import('~/utils/folderImport'),
      import('~/lib/persistence/history/useChatHistory'),
      import('~/lib/persistence/storage/db'),
    ]);

    if (!persistence.db) {
      toast.error('Projects can’t be saved here, so the folder can’t be opened.');
      return;
    }

    const messages = await createChatFromFileContents(picked.files, picked.binary, name);
    const projectId = await createChatFromMessages(persistence.db, name, messages);

    rememberFolder([projectId], folder);
    navigate(`/chat/${projectId}`);
    toast.success(`${importSummary(name, picked)} Save to my computer writes changes back to this folder.`, {
      autoClose: 6000,
    });
  } catch (error) {
    toast.error(`Couldn’t open “${folder.name}”. ${errorText(error)}`);
  } finally {
    toast.dismiss(progress);
  }
}

/**
 * Writes the open project's files into its folder on this computer. Picks a
 * folder first when the project has none yet (or chooseAnother is set).
 */
export async function saveProjectToComputer({ chooseAnother = false } = {}): Promise<void> {
  const desktop = getDesktop();

  if (!desktop) {
    return;
  }

  const [{ workbenchStore }, keys] = await Promise.all([
    import('~/lib/stores/workspace/workbench'),
    currentProjectKeys(),
  ]);

  const project = projectFilesForDisk(workbenchStore.files.get());

  if (project.files.length === 0) {
    toast.info('There are no files to save yet. Build something first.');
    return;
  }

  let folder = chooseAnother ? null : rememberedFolder(keys);
  let picked = false;

  if (folder) {
    rememberFolder(keys, folder); // also under the project's other id
  }

  const pick = async () => {
    const next = await desktop.pickFolder();

    if (next) {
      picked = true;
      rememberFolder(keys, next);
    }

    return next;
  };

  try {
    folder ??= await pick();
  } catch (error) {
    toast.error(errorText(error));
    return;
  }

  if (!folder) {
    return; // cancelled
  }

  const progress = toast.loading(`Saving to “${folder.name}”…`);

  const write = async (target: DevrDesktopFolder) => {
    let written = 0;

    for (const batch of batchesForWrite(project.files)) {
      written += (await desktop.writeFiles(target.id, batch)).written.length;
    }

    return written;
  };

  try {
    let written: number;

    try {
      written = await write(folder);
    } catch (error) {
      // The folder id expires when the desktop app restarts or switches servers: ask for the folder again.
      if (picked || !isLostFolderError(error)) {
        throw error;
      }

      forgetFolder(folder.id);
      toast.info(`Devr needs permission for “${folder.name}” again. Choose the folder to keep saving there.`);

      const again = await pick();

      if (!again) {
        return;
      }

      folder = again;
      written = await write(folder);
    }

    const target = folder;

    toast.success(
      <div>
        <p>{saveSummary(target.name, written, project)}</p>
        <button
          type="button"
          className="mt-1.5 bg-transparent p-0 text-[13px] font-medium text-accent-600 underline-offset-2 hover:underline dark:text-accent-400"
          onClick={() => void desktop.revealInFinder(target.id).catch(() => undefined)}
        >
          Show in {finderName(desktop.platform)}
        </button>
      </div>,
      { autoClose: 6000 },
    );
  } catch (error) {
    toast.error(`Couldn’t save to “${folder.name}”. ${errorText(error)}`);
  } finally {
    toast.dismiss(progress);
  }
}

/** The folder remembered for the project on screen, for menu labels. */
export async function currentProjectFolder(): Promise<DevrDesktopFolder | null> {
  return rememberedFolder(await currentProjectKeys());
}
