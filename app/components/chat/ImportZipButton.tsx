import { type UIMessage } from 'ai';
import { type ChangeEvent, useState, useRef } from 'react';
import { toast as notify } from 'react-toastify';
import { ZIP_AUTORUN_KEY, skippedBinaryMessage, zipChatTitle, zipFollowUpPrompt } from './import-choices';
import { Button as ActionButton } from '~/components/ui/Button';
import { classNames as cx } from '~/utils/classNames';
import { eventLogger } from '~/utils/logger';
import { userMessage } from '~/utils/userMessage';

type ImportZipButtonProps = {
  className?: string;
  importChat?: (title: string, messages: UIMessage[]) => Promise<void>;
};

const TRIGGER_LOOK = cx(
  'h-10 min-w-[120px] px-4 py-2 gap-2 justify-center',
  'text-devr-elements-textPrimary bg-devr-elements-background-depth-1 border border-devr-elements-borderColor',
  'transition-all duration-200 ease-in-out hover:bg-devr-elements-background-depth-2',
);

/* The new chat reads this on mount and sends it as its first prompt. */
function queueFollowUp(prompt: string | undefined | null) {
  if (prompt) {
    localStorage.setItem(ZIP_AUTORUN_KEY, prompt);
  } else {
    localStorage.removeItem(ZIP_AUTORUN_KEY);
  }
}

/** "Import ZIP" on the landing page: opens an archive's text files as a new chat. */
export function ImportZipButton({ className, importChat }: ImportZipButtonProps) {
  const picker = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);

  const importArchive = async (zip: File) => {
    setImporting(true);

    const progress = notify.loading(`Importing ${zip.name}…`);
    const zipName = zip.name;

    try {
      // JSZip is only loaded when someone actually imports an archive.
      const zipImport = await import('~/utils/zipImport');
      const result = await zipImport.createChatFromZip(zip);
      const { messages, skippedBinary, skippedIgnored, totalFiles } = result;

      if (skippedBinary) {
        eventLogger.warn('Skipping binary files during ZIP import', { zipName, binaryCount: skippedBinary });
        notify.info(skippedBinaryMessage(skippedBinary));
      }

      /*
       * The follow-up must be queued before importChat navigates. Without a
       * handler (the server-render fallback) nothing is queued at all.
       */
      if (importChat) {
        queueFollowUp(zipFollowUpPrompt(result));
        await importChat(zipChatTitle(zipName), messages);
      }

      eventLogger.info('ZIP imported successfully', {
        zipName,
        binaryFileCount: skippedBinary,
        ignoredFileCount: skippedIgnored,
        textFileCount: totalFiles - skippedBinary - skippedIgnored,
      });
      notify.success('ZIP imported successfully');
    } catch (failure) {
      eventLogger.error('Failed to import ZIP', failure, { zipName });
      notify.error(userMessage(failure, 'Failed to import ZIP'));
    } finally {
      notify.dismiss(progress);
      setImporting(false);
    }
  };

  const onPick = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const zip = input.files?.[0];

    if (zip) {
      // Cleared afterwards so picking the same archive again fires another change.
      void importArchive(zip).finally(() => {
        input.value = '';
      });
    }
  };

  return (
    <>
      <input ref={picker} type="file" accept=".zip" className="hidden" onChange={onPick} />
      <ActionButton
        size="lg"
        variant="default"
        title="Import ZIP"
        disabled={importing}
        onClick={() => picker.current?.click()}
        className={cx(TRIGGER_LOOK, className)}
      >
        <span className="w-4 h-4 i-ph:file-zip" />
        {importing ? 'Importing…' : 'Import ZIP'}
      </ActionButton>
    </>
  );
}
