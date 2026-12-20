import { type UIMessage } from 'ai';
import { type ChangeEvent, useState, useRef } from 'react';
import { toast as notify } from 'react-toastify';
import { pathInFolder, pickFolderFiles, tooManyFilesMessage } from './import-choices';
import { Button as ActionButton } from '~/components/ui/Button';
import { classNames as cx } from '~/utils/classNames';
import { MAX_FILES as FILE_LIMIT, isBinaryFile } from '~/utils/fileUtils';
import { createChatFromFolder as folderToMessages } from '~/utils/folderImport';
import { eventLogger } from '~/utils/logger';

type ImportFolderButtonProps = {
  className?: string;
  importChat?: (title: string, messages: UIMessage[]) => Promise<void>;
};

const TRIGGER_LOOK = cx(
  'h-10 min-w-[120px] px-4 py-2 gap-2 justify-center',
  'text-devr-elements-textPrimary bg-devr-elements-background-depth-1 border border-devr-elements-borderColor',
  'transition-all duration-200 ease-in-out hover:bg-devr-elements-background-depth-2',
);

/** Turns a plain file input into a folder picker; React has no typed prop for it. */
function allowFolders(input: HTMLInputElement | null) {
  input?.setAttribute('webkitdirectory', '');
  input?.setAttribute('directory', '');
}

/** "Import Folder" in the browser: opens a local folder's text files as a new chat. */
export function ImportFolderButton({ className, importChat }: ImportFolderButtonProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);

  const importFolder = async (picked: File[]) => {
    const pick = pickFolderFiles(picked);

    if (pick.kind === 'empty') {
      eventLogger.error('File import failed - no valid files', new Error('No valid files found'), {
        folderName: 'Unknown Folder',
      });
      notify.error('No files found in the selected folder');

      return;
    }

    if (pick.kind === 'too-many') {
      eventLogger.error('File import failed - too many files', new Error(`Too many files: ${pick.count}`), {
        fileCount: pick.count,
        maxFiles: FILE_LIMIT,
      });
      notify.error(tooManyFilesMessage(pick.count));

      return;
    }

    const { folderName, files } = pick;

    setImporting(true);

    const progress = notify.loading(`Importing ${folderName}...`);

    try {
      const textFiles: File[] = [];
      const binaryPaths: string[] = [];

      const binaryFlags = await Promise.all(files.map((file) => isBinaryFile(file)));

      files.forEach((file, position) => {
        if (binaryFlags[position]) {
          binaryPaths.push(pathInFolder(file));
        } else {
          textFiles.push(file);
        }
      });

      if (!textFiles.length) {
        eventLogger.error('File import failed - no text files', new Error('No text files found'), { folderName });
        notify.error('No text files found in the selected folder');

        return;
      }

      if (binaryPaths.length) {
        eventLogger.warn('Skipping binary files during import', { folderName, binaryCount: binaryPaths.length });
        notify.info(`Skipping ${binaryPaths.length} binary files`);
      }

      const messages = await folderToMessages(textFiles, binaryPaths, folderName);

      await importChat?.(folderName, [...messages]);

      eventLogger.info('Folder imported successfully', {
        folderName,
        binaryFileCount: binaryPaths.length,
        textFileCount: textFiles.length,
      });
      notify.success('Folder imported successfully');
    } catch (failure) {
      eventLogger.error('Failed to import folder', failure, { folderName });
      notify.error('Failed to import folder');
    } finally {
      notify.dismiss(progress);
      setImporting(false);
    }
  };

  const openPicker = () => inputRef.current?.click();

  const onPick = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;

    void importFolder(Array.from(input.files ?? [])).finally(() => {
      input.value = '';
    });
  };

  return (
    <>
      <input
        ref={(input) => {
          inputRef.current = input;
          allowFolders(input);
        }}
        type="file"
        className="hidden"
        onChange={onPick}
      />
      <ActionButton
        size="lg"
        variant="default"
        title="Import Folder"
        disabled={importing}
        onClick={openPicker}
        className={cx(TRIGGER_LOOK, className)}
      >
        <span className="w-4 h-4 i-ph:upload-simple" />
        {importing ? 'Importing...' : 'Import Folder'}
      </ActionButton>
    </>
  );
}
