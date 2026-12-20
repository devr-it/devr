import { useStore as useAtom } from '@nanostores/react';
import { useId, useState, type FormEvent } from 'react';
import { toast as notify } from 'react-toastify';
import { GitHubTokenForm } from './GitHubTokenForm';
import { inputClass, primaryButton, secondaryButton } from '~/components/settings/ui';
import { DialogRoot, Dialog, DialogTitle, DialogDescription } from '~/components/ui/Dialog';
import { pushProject, repositoryName } from '~/lib/github/api';
import { githubConnection } from '~/lib/github/connection';
import { projectFilesForPush } from '~/lib/github/project-files';
import { chatMetadata, description as chatTitle } from '~/lib/persistence/history/useChatHistory';
import { streamingState as replyStreaming } from '~/lib/stores/conversation/streaming';
import { workbenchStore as workbench } from '~/lib/stores/workspace/workbench';
import { classNames as cx } from '~/utils/classNames';
import { userMessage } from '~/utils/userMessage';

const DIALOG_NOTE =
  "Saves the project's source as a new commit. Installed packages, build output and .env files stay out.";

function suggestedName(): string {
  const gitUrl = chatMetadata.get()?.gitUrl;
  const fromUrl = gitUrl?.match(/github\.com\/[^/]+\/([^/#?]+?)(?:\.git)?(?:[#?].*)?$/)?.[1];

  return repositoryName(fromUrl || chatTitle.get() || 'devr-project');
}

function PushDialog({ onClose }: { onClose: () => void }) {
  const id = useId();
  const connection = useAtom(githubConnection);
  const [name, setName] = useState(suggestedName);
  const [isPrivate, setPrivate] = useState(true);
  const [message, setMessage] = useState('Update from Devr');
  const [progress, setProgress] = useState('');
  const [problem, setProblem] = useState('');

  const busy = Boolean(progress);

  const push = async () => {
    if (!connection) {
      return;
    }

    setProblem('');
    setProgress('Collecting files');

    try {
      const { files, skipped } = projectFilesForPush(workbench.files.get());

      const result = await pushProject(
        connection.token,
        { name: repositoryName(name), private: isPrivate, message: message.trim() || 'Update from Devr', files },
        setProgress,
      );

      notify.success(
        <span>
          {result.created ? 'Created' : 'Updated'}{' '}
          <a href={result.repo.html_url} target="_blank" rel="noreferrer" className="underline">
            {result.repo.full_name}
          </a>
          {skipped.length ? `. Left out ${skipped.length} file${skipped.length === 1 ? '' : 's'} over 10 MB.` : '.'}
        </span>,
        { autoClose: 8000 },
      );
      onClose();
    } catch (failure) {
      setProblem(userMessage(failure, 'Saving to GitHub failed.', 'GitHub'));
    } finally {
      setProgress('');
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void push();
  };

  return (
    <DialogRoot open onOpenChange={(open) => !open && !busy && onClose()}>
      <Dialog
        onClose={busy ? undefined : onClose}
        className="w-[min(520px,calc(100vw-2rem))] !rounded-[20px] !bg-devr-elements-background-depth-1 p-6"
      >
        <DialogTitle>Push to GitHub</DialogTitle>
        <DialogDescription>{DIALOG_NOTE}</DialogDescription>

        {!connection ? (
          <div className="mt-5">
            <GitHubTokenForm submitLabel="Connect" />
          </div>
        ) : (
          <form noValidate className="mt-5 flex flex-col gap-4" onSubmit={submit}>
            <label htmlFor={`${id}-name`} className="block text-[13px] font-medium text-devr-elements-textPrimary">
              Repository
              <div className="mt-1.5 flex items-center gap-1.5">
                <span className="shrink-0 text-[13px] text-devr-elements-textSecondary">{connection.user.login} /</span>
                <input
                  id={`${id}-name`}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={() => setName(repositoryName(name))}
                  disabled={busy}
                  className={cx(inputClass)}
                />
              </div>
              <span className="mt-1 block text-[12px] font-normal text-devr-elements-textTertiary">
                Created if it does not exist. If it does, its files are replaced by the project's.
              </span>
            </label>

            <label htmlFor={`${id}-message`} className="block text-[13px] font-medium text-devr-elements-textPrimary">
              Commit message
              <input
                id={`${id}-message`}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                disabled={busy}
                className={cx(inputClass, 'mt-1.5')}
              />
            </label>

            <label className="flex items-center gap-2 text-[13px] text-devr-elements-textPrimary">
              <input
                type="checkbox"
                checked={isPrivate}
                onChange={(e) => setPrivate(e.target.checked)}
                disabled={busy}
              />
              Private repository (when it is created)
            </label>

            {problem ? (
              <p role="alert" className="text-[12.5px] text-red-600 dark:text-red-400">
                {problem}
              </p>
            ) : null}

            <div className="mt-2 flex items-center justify-end gap-2">
              {busy ? (
                <span role="status" className="mr-auto text-[13px] text-devr-elements-textSecondary">
                  {progress}…
                </span>
              ) : null}
              <button type="button" className={secondaryButton} onClick={onClose} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className={primaryButton} disabled={busy || !repositoryName(name)}>
                {busy ? 'Pushing…' : 'Push'}
              </button>
            </div>
          </form>
        )}
      </Dialog>
    </DialogRoot>
  );
}

/** Without a workspace server there is no Devr publishing, so a project can be saved to GitHub instead. */
export function PushToGitHubButton() {
  const files = useAtom(workbench.files);
  const streaming = useAtom(replyStreaming);
  const [dialogOpen, showDialog] = useState(false);
  const nothingToPush = !Object.values(files).some((entry) => entry?.type === 'file');

  return (
    <>
      <button
        type="button"
        onClick={() => showDialog(true)}
        disabled={streaming || nothingToPush}
        className="flex items-center gap-1.5 rounded-md bg-accent-500 px-3 py-1.5 text-xs text-onaccent hover:bg-devr-elements-button-primary-backgroundHover disabled:cursor-not-allowed disabled:opacity-60"
      >
        <span className="i-ph:github-logo" aria-hidden="true" />
        Push to GitHub
      </button>
      {dialogOpen ? <PushDialog onClose={() => showDialog(false)} /> : null}
    </>
  );
}
