import * as Modal from '@radix-ui/react-dialog';
import { useState } from 'react';
import { toast as notify } from 'react-toastify';
import { chatId as openChatId } from '~/lib/persistence/history/useChatHistory';
import { type CheckpointInfo } from '~/lib/team/checkpoints';
import { classNames as cx } from '~/utils/classNames';
import { userMessage } from '~/utils/userMessage';

/*
 * Shown under every build in the chat: the checkpoint it created and, for older
 * ones, "Roll back here". Rolling back restores the files (the chat's rewind)
 * and, when it was kept, the app's Dev data.
 */

export interface DataCheckpointSummary {
  users: number;
  records: number;
}

interface Props {
  messageId: string;
  checkpoint: CheckpointInfo;
  data?: DataCheckpointSummary;
  onRollback: (messageId: string) => void;
}

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

export function CheckpointRow({ messageId, checkpoint, data, onRollback }: Props) {
  const [confirming, setConfirming] = useState(false);
  const [withData, setWithData] = useState(true);
  const [busy, setBusy] = useState(false);

  const rollBack = async () => {
    setBusy(true);

    try {
      if (data && withData) {
        const response = await fetch('/api/checkpoints', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ op: 'restore', project: openChatId.get(), messageId }),
        });

        if (!response.ok) {
          const body = (await response.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? 'Could not restore the test data.');
        }
      }

      onRollback(messageId);
    } catch (error) {
      setBusy(false);
      notify.error(userMessage(error, 'Could not roll back.'));
    }
  };

  return (
    <div className="mt-3 flex items-center gap-2 rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-3 py-2 text-[12.5px]">
      <span className="i-ph:flag-checkered text-[15px] text-devr-elements-textSecondary" />
      <span className="font-medium text-devr-elements-textPrimary">Checkpoint {checkpoint.number}</span>
      {data ? (
        <span className="hidden truncate text-devr-elements-textTertiary sm:inline">
          code and test data ({plural(data.users, 'user')}, {plural(data.records, 'record')})
        </span>
      ) : (
        <span className="hidden truncate text-devr-elements-textTertiary sm:inline">code</span>
      )}
      {checkpoint.latest ? (
        <span className="ml-auto rounded-full bg-devr-elements-background-depth-3 px-2 py-0.5 text-[11px] text-devr-elements-textSecondary">
          Current
        </span>
      ) : (
        <Modal.Root open={confirming} onOpenChange={(next) => !busy && setConfirming(next)}>
          <Modal.Trigger asChild>
            <button
              type="button"
              className="ml-auto inline-flex h-7 items-center gap-1.5 rounded-[8px] bg-transparent px-2 text-[12.5px] font-medium text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textPrimary"
            >
              <span className="i-ph:arrow-counter-clockwise" /> Roll back here
            </button>
          </Modal.Trigger>
          <Modal.Portal>
            <Modal.Overlay className="fixed inset-0 z-[1000] bg-black/50 backdrop-blur-[2px]" />
            <Modal.Content className="fixed left-1/2 top-1/2 z-[1001] w-[min(440px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-[18px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-5 shadow-[var(--studio-shadow-lg)] outline-none">
              <Modal.Title className="text-[17px] font-semibold text-devr-elements-textPrimary">
                Roll back to checkpoint {checkpoint.number}?
              </Modal.Title>
              <Modal.Description className="mt-2 text-[13.5px] leading-[1.55] text-devr-elements-textSecondary">
                The project's files go back to how they were after this build, and the chat continues from here. Prod is
                not affected.
              </Modal.Description>
              {data ? (
                <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-[12px] border border-devr-elements-borderColor p-3">
                  <input
                    type="checkbox"
                    checked={withData}
                    onChange={(event) => setWithData(event.target.checked)}
                    className="mt-0.5 accent-[rgb(var(--sy-accent-500))]"
                  />
                  <span className="text-[13px] leading-[1.5]">
                    <span className="block font-medium text-devr-elements-textPrimary">Also restore test data</span>
                    <span className="text-devr-elements-textTertiary">
                      Dev users and records go back to {plural(data.users, 'user')} and {plural(data.records, 'record')}
                      . Everyone signs in again on Dev.
                    </span>
                  </span>
                </label>
              ) : null}
              <div className="flex gap-2 justify-end mt-5">
                <Modal.Close asChild>
                  <button
                    type="button"
                    disabled={busy}
                    className="h-9 rounded-[10px] bg-transparent px-3.5 text-[13px] font-medium text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-2"
                  >
                    Cancel
                  </button>
                </Modal.Close>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void rollBack()}
                  className={cx(
                    'inline-flex h-9 items-center gap-1.5 rounded-[10px] bg-accent-500 px-3.5 text-[13px] font-medium text-onaccent',
                    busy && 'opacity-60',
                  )}
                >
                  {busy ? <span className="i-svg-spinners:90-ring-with-bg" /> : null}
                  Roll back
                </button>
              </div>
            </Modal.Content>
          </Modal.Portal>
        </Modal.Root>
      )}
    </div>
  );
}
