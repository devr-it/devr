import type { UIMessage } from 'ai';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ImportFolderButton } from '~/components/chat/ImportFolderButton';
import { Button } from '~/components/ui/Button';
import { openFolderFromComputer } from '~/lib/desktop/actions';
import { useDevrDesktop } from '~/lib/desktop/useDevrDesktop';
import { classNames } from '~/utils/classNames';

type ImportChat = (description: string, messages: UIMessage[]) => Promise<void>;

/*
 * The "start from a folder" entry point. The desktop app opens a real folder on
 * disk (so saves can go back to it); the web build falls back to uploading one.
 */
export function FolderImportChoice(props: { className?: string; importChat?: ImportChat }) {
  const onDesktop = useDevrDesktop();
  const navigate = useNavigate();
  const [opening, setOpening] = useState(false);

  if (!onDesktop) {
    return <ImportFolderButton className={props.className} importChat={props.importChat} />;
  }

  const pickFolder = async () => {
    setOpening(true);

    try {
      await openFolderFromComputer(navigate);
    } finally {
      setOpening(false);
    }
  };

  const icon = opening ? 'i-ph:spinner animate-spin' : 'i-ph:folder-open';

  return (
    <Button
      variant="default"
      size="lg"
      title="Open a folder from my computer"
      className={classNames('gap-2', props.className)}
      disabled={opening}
      aria-busy={opening}
      onClick={pickFolder}
    >
      <span aria-hidden className={`${icon} w-4 h-4`} />
      {opening ? 'Opening…' : 'A folder on my computer'}
    </Button>
  );
}
