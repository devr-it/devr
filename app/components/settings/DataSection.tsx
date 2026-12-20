import Cookies from 'js-cookie';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { toast } from 'react-toastify';
import { Group, Row, SectionHeader, dangerButton, secondaryButton } from './ui';
import { useCloudEdition } from '~/components/team/StudioRail';
import { confirmAction } from '~/components/ui/ConfirmHost';
import { db, getAllChatRecords, getMessagesByIdRaw, setMessages } from '~/lib/persistence';
import {
  applyPreferences,
  backupFileName,
  buildBackup,
  collectPreferences,
  parseBackup,
  removeSecrets,
  resetPreferences,
  type CookieJar,
} from '~/lib/persistence/storage/backup';
import { deleteAllChats } from '~/lib/persistence/storage/chats';
import { downloadBlob } from '~/utils/downloadBlob';
import { userMessage } from '~/utils/userMessage';

const cookieJar: CookieJar = {
  get: (name) => Cookies.get(name),
  set: (name, value) => Cookies.set(name, value, { expires: 365, sameSite: 'lax' }),
  remove: (name) => Cookies.remove(name),
};

function downloadJson(value: unknown, fileName: string) {
  downloadBlob(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }), fileName);
}

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

export default function DataSection() {
  // Devr Cloud has no keys of people's own, so nothing here mentions them.
  const cloud = useCloudEdition();
  const [chatCount, setChatCount] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const refreshCount = async () => {
    setChatCount(db ? (await getAllChatRecords(db)).length : 0);
  };

  useEffect(() => {
    refreshCount().catch(() => setChatCount(0));
  }, []);

  const run = async (label: string, task: () => Promise<void>) => {
    setBusy(label);

    try {
      await task();
    } catch (error) {
      toast.error(userMessage(error, 'Something went wrong.'));
    } finally {
      setBusy(null);
    }
  };

  const exportChats = () =>
    run('export-chats', async () => {
      if (!db) {
        throw new Error('Chats are not saved in this browser.');
      }

      const chats = await getAllChatRecords(db);

      if (!chats.length) {
        toast.info('There are no chats to back up yet.');
        return;
      }

      downloadJson(buildBackup({ chats }), backupFileName('chats'));
      toast.success(`Backed up ${plural(chats.length, 'chat')}.`);
    });

  const exportSettings = () =>
    run('export-settings', async () => {
      downloadJson(
        buildBackup({ preferences: collectPreferences(localStorage, cookieJar) }),
        backupFileName('settings'),
      );
      toast.success(cloud ? 'Settings backed up.' : 'Settings backed up. API keys are never included.');
    });

  const restore = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';

    if (!file) {
      return;
    }

    run('restore', async () => {
      const { chats, preferences, skipped } = parseBackup(await file.text());
      const done: string[] = [];

      if (chats.length) {
        if (!db) {
          throw new Error('Chats are not saved in this browser.');
        }

        let added = 0;

        for (const chat of chats) {
          if (await getMessagesByIdRaw(db, chat.id)) {
            continue;
          }

          await setMessages(db, chat.id, chat.messages, chat.urlId, chat.description, chat.timestamp, chat.metadata);
          added++;
        }

        done.push(
          added === chats.length
            ? `${plural(added, 'chat')} added`
            : `${added} of ${chats.length} chats added (the rest were already here)`,
        );
      }

      if (preferences) {
        done.push(`${plural(applyPreferences(preferences, localStorage, cookieJar), 'setting')} restored`);
      }

      if (skipped) {
        done.push(`${plural(skipped, 'damaged chat')} skipped`);
      }

      toast.success(`${done.join(', ')}. Reloading…`);
      setTimeout(() => window.location.reload(), 1200);
    });
  };

  const deleteChats = () =>
    run('delete-chats', async () => {
      if (!db || !chatCount) {
        return;
      }

      const confirmed = await confirmAction({
        title: 'Delete every chat in this browser?',
        description: `This removes ${plural(chatCount, 'chat')} and their saved versions from this browser. Download a backup first if you may want them back.`,
        confirmLabel: 'Delete chats',
        destructive: true,
        typeToConfirm: 'delete',
      });

      if (!confirmed) {
        return;
      }

      // One bulk call: atomic in the browser; on a team server only this member's own projects go.
      const { chats } = await deleteAllChats(db);
      toast.success(`Deleted ${plural(chats.length, 'chat')}.`);
      window.location.assign('/');
    });

  const resetSettings = () =>
    run('reset', async () => {
      const confirmed = await confirmAction({
        title: 'Reset settings?',
        description: cloud
          ? 'Theme, layout and other choices go back to their defaults. Chats stay.'
          : 'Theme, layout, model choices and provider settings go back to their defaults. Chats and API keys stay.',
        confirmLabel: 'Reset settings',
        destructive: true,
      });

      if (!confirmed) {
        return;
      }

      resetPreferences(localStorage, cookieJar);
      toast.success('Settings reset. Reloading…');
      setTimeout(() => window.location.reload(), 1000);
    });

  const forgetKeys = () =>
    run('keys', async () => {
      const confirmed = await confirmAction({
        title: 'Remove saved API keys?',
        description:
          'Keys you entered in this browser are removed. Keys your team set up on the server are not affected.',
        confirmLabel: 'Remove keys',
        destructive: true,
      });

      if (!confirmed) {
        return;
      }

      removeSecrets(cookieJar);
      toast.success('API keys removed from this browser.');
    });

  const label = (key: string, idle: string, working: string) => (busy === key ? working : idle);

  return (
    <>
      <SectionHeader
        title="Data"
        description="Back up, restore or clear the chats and settings saved in this browser."
      />

      <Group
        title="Backups"
        description={
          cloud
            ? 'Keep a copy of your chats and settings, or put one back.'
            : 'Backup files never contain API keys or connection tokens.'
        }
      >
        <Row
          label="Chats"
          description={chatCount === null ? 'Counting…' : `${plural(chatCount, 'chat')} saved in this browser.`}
        >
          <button
            type="button"
            className={secondaryButton}
            disabled={Boolean(busy) || !chatCount}
            onClick={exportChats}
          >
            {label('export-chats', 'Download backup', 'Preparing…')}
          </button>
        </Row>
        <Row
          label="Settings"
          description={
            cloud ? 'Theme, layout and other choices.' : 'Theme, layout, model choices and provider settings.'
          }
        >
          <button type="button" className={secondaryButton} disabled={Boolean(busy)} onClick={exportSettings}>
            {label('export-settings', 'Download backup', 'Preparing…')}
          </button>
        </Row>
        <Row label="Restore" description="Add chats and settings from a Devr backup file. Chats already here are kept.">
          <input ref={fileInput} type="file" accept="application/json,.json" className="hidden" onChange={restore} />
          <button
            type="button"
            className={secondaryButton}
            disabled={Boolean(busy)}
            onClick={() => fileInput.current?.click()}
          >
            {label('restore', 'Choose file…', 'Restoring…')}
          </button>
        </Row>
      </Group>

      <Group title="Clear data">
        <Row label="Delete all chats" description="Removes every chat and its saved versions from this browser.">
          <button type="button" className={dangerButton} disabled={Boolean(busy) || !chatCount} onClick={deleteChats}>
            Delete chats
          </button>
        </Row>
        <Row
          label="Reset settings"
          description={
            cloud
              ? 'Puts theme, layout and other choices back to their defaults.'
              : 'Puts theme, layout and model choices back to their defaults.'
          }
        >
          <button type="button" className={dangerButton} disabled={Boolean(busy)} onClick={resetSettings}>
            Reset
          </button>
        </Row>
        {cloud ? null : (
          <Row label="Remove saved API keys" description="Forgets the keys you entered in this browser.">
            <button type="button" className={dangerButton} disabled={Boolean(busy)} onClick={forgetKeys}>
              Remove keys
            </button>
          </Row>
        )}
      </Group>
    </>
  );
}
