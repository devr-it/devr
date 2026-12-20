import { type UIMessage } from 'ai';
import BranchIcon from 'lucide-react/icons/git-branch';
import { useState } from 'react';
import { toast as notify } from 'react-toastify';
import { buildCloneImport } from '~/components/git/clone-import';
import { RepositoryPicker } from '~/components/github/RepositoryPicker';
import { Button as ActionButton } from '~/components/ui/Button';
import { DialogRoot, Dialog, DialogTitle, DialogDescription } from '~/components/ui/Dialog';
import { LoadingOverlay as BusyOverlay } from '~/components/ui/LoadingOverlay';
import { useGit as useGitClient } from '~/lib/hooks/useGit';
import { type IChatMetadata } from '~/lib/persistence/storage/db';
import { classNames as cx } from '~/utils/classNames';
import { createScopedLogger as scopedLogger } from '~/utils/logger';

const log = scopedLogger('RepoClone');

type ImportChat = (description: string, messages: UIMessage[], metadata?: IChatMetadata) => Promise<void>;

type GitCloneButtonProps = {
  className?: string;
  importChat?: ImportChat;
};

const TRIGGER_LOOK = cx(
  'h-10 min-w-[120px] px-4 py-2 gap-2 justify-center',
  'text-devr-elements-textPrimary bg-devr-elements-background-depth-1 border border-devr-elements-borderColor',
  'transition-all duration-200 ease-in-out hover:bg-devr-elements-background-depth-2',
);

/** "Clone a repo" on the landing page: choose a repository, clone it and open it as a new chat. */
export default function GitCloneButton(props: GitCloneButtonProps) {
  const git = useGitClient();
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);

  const onPicked = async (repoUrl: string) => {
    if (!git.ready) {
      return;
    }

    setChoosing(false);
    setBusy(true);

    try {
      // A failed clone has already been explained by the git hook's own toast.
      let cloned: Awaited<ReturnType<typeof git.gitClone>> | undefined;

      try {
        cloned = await git.gitClone(repoUrl);
      } catch (cloneError: unknown) {
        log.error('Clone failed', cloneError);
      }

      if (cloned && props.importChat) {
        const opened = await buildCloneImport({ repoUrl, ...cloned });
        await props.importChat(opened.title, opened.messages, opened.metadata);
      }
    } catch (importError) {
      log.error('Repository import failed', importError);
      notify.error('Failed to import repository');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ActionButton
        size="lg"
        variant="default"
        title="Clone a repo"
        disabled={busy || !git.ready}
        onClick={() => setChoosing(true)}
        className={cx(TRIGGER_LOOK, props.className)}
      >
        <BranchIcon className="w-4 h-4" />
        Clone a repo
      </ActionButton>

      {choosing ? (
        <DialogRoot open onOpenChange={setChoosing}>
          <Dialog
            onClose={() => setChoosing(false)}
            className="p-6 w-[min(640px,calc(100vw-2rem))] !rounded-[20px] !bg-devr-elements-background-depth-1"
          >
            <DialogTitle>Clone a repository</DialogTitle>
            <DialogDescription>Open one of your GitHub repositories as a new project.</DialogDescription>
            <div className="mt-5">
              <RepositoryPicker onClone={onPicked} />
            </div>
          </Dialog>
        </DialogRoot>
      ) : null}

      {busy ? <BusyOverlay message="Please wait while we clone the repository..." /> : null}
    </>
  );
}
