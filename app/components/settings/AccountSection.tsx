import { useStore as useNanoStore } from '@nanostores/react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { Form, useRevalidator } from 'react-router';
import { toast as notify } from 'react-toastify';
import { EmailSettings } from './EmailSettings';
import { SignInMethods } from './SignInMethods';
import { blobToDataUrl, resizePhoto } from './photo';
import {
  dangerButton,
  FieldError,
  Group,
  inputClass,
  primaryButton,
  quietButton,
  Row,
  secondaryButton,
  SectionHeader,
} from './ui';
import { PersonAvatar } from '~/components/ui/PersonAvatar';
import { profileStore, updateProfile } from '~/lib/stores/profile';
import { NAME_MAX_LENGTH, normalizeDisplayName, validateDisplayName } from '~/lib/team/account';
import { isAdminRole, isOwnerRole } from '~/lib/team/roles';
import type { SettingsAccount } from '~/routes/settings';

async function errorFrom(response: Response, fallback: string) {
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  return body?.error || fallback;
}

interface PhotoControlsProps {
  name: string;
  photoUrl: string | null;
  busy: boolean;
  onPick: (file: File) => void;
  onRemove: () => void;
  note: string;
}

function PhotoRow({ name, photoUrl, busy, onPick, onRemove, note }: PhotoControlsProps) {
  const input = useRef<HTMLInputElement>(null);
  const inputId = useId();

  return (
    <div className="flex flex-col gap-4 border-b border-devr-elements-borderColor px-5 py-5 sm:flex-row sm:items-center">
      <PersonAvatar name={name} photoUrl={photoUrl} className="h-16 w-16 text-[22px]" />
      <div className="flex-1 min-w-0">
        <div className="text-[14px] font-medium text-devr-elements-textPrimary">Your photo</div>
        <p className="mt-0.5 text-[13px] text-devr-elements-textSecondary">{note}</p>
      </div>
      <div className="flex gap-2 items-center">
        <input
          ref={input}
          id={inputId}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={({ target }) => {
            const [chosen] = Array.from(target.files ?? []);

            // Reset so choosing the same photo again still fires.
            target.value = '';

            if (chosen) {
              onPick(chosen);
            }
          }}
        />
        <button type="button" className={secondaryButton} disabled={busy} onClick={() => input.current?.click()}>
          {busy ? 'Saving…' : photoUrl ? 'Change photo' : 'Add photo'}
        </button>
        {photoUrl ? (
          <button type="button" className={quietButton} disabled={busy} onClick={onRemove}>
            Remove
          </button>
        ) : null}
      </div>
    </div>
  );
}

function NameRow({ initial, onSave }: { initial: string; onSave: (name: string) => Promise<boolean> }) {
  const [value, setValue] = useState(initial);
  const [problem, setProblem] = useState<string>();
  const [isSaving, setIsSaving] = useState(false);
  const id = useId();
  const cleaned = normalizeDisplayName(value);
  const changed = cleaned !== normalizeDisplayName(initial);

  const submit = async (submitted: FormEvent) => {
    submitted.preventDefault();

    const invalid = validateDisplayName(value);

    if (invalid) {
      setProblem(invalid);
      return;
    }

    setIsSaving(true);

    const stored = await onSave(cleaned);
    setIsSaving(false);

    // Show the tidied name (extra spaces removed) once it is stored.
    if (stored) {
      setValue(cleaned);
    }
  };

  return (
    <form onSubmit={submit} className="border-b border-devr-elements-borderColor px-5 py-4 last:border-b-0" noValidate>
      <label htmlFor={id} className="text-[14px] font-medium text-devr-elements-textPrimary">
        Name
      </label>
      <div className="mt-2 flex flex-col gap-2 sm:flex-row">
        <input
          id={id}
          value={value}
          maxLength={NAME_MAX_LENGTH}
          autoComplete="name"
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${id}-error` : undefined}
          className={inputClass}
          onChange={({ target }) => {
            setValue(target.value);
            setProblem(undefined);
          }}
        />
        <button type="submit" className={primaryButton} disabled={!changed || isSaving}>
          {isSaving ? 'Saving…' : 'Save'}
        </button>
      </div>
      <FieldError id={`${id}-error`} message={problem} />
    </form>
  );
}

function TeamAccount({ account }: { account: SettingsAccount }) {
  const revalidator = useRevalidator();
  const [photoUrl, setPhotoUrl] = useState(account.photoUrl);
  const [photoBusy, setPhotoBusy] = useState(false);
  const emailId = useId();

  const saveName = async (name: string) => {
    try {
      const response = await fetch('/api/account', {
        method: 'PATCH',
        body: JSON.stringify({ name }),
        headers: { 'content-type': 'application/json' },
      });

      if (!response.ok) {
        notify.error(await errorFrom(response, 'Your name could not be saved. Try again.'));
        return false;
      }

      notify.success('Name saved');
      void revalidator.revalidate();

      return true;
    } catch {
      notify.error('Your name could not be saved. Check your connection and try again.');
      return false;
    }
  };

  const uploadPhoto = async (file: File) => {
    setPhotoBusy(true);

    try {
      const photo = await resizePhoto(file);
      const body = new FormData();
      body.append('photo', photo, photo.type === 'image/webp' ? 'photo.webp' : 'photo.jpg');

      const response = await fetch('/api/account/photo', { method: 'POST', body });

      if (!response.ok) {
        notify.error(await errorFrom(response, 'Your photo could not be saved. Try another image.'));
        return;
      }

      const result = (await response.json()) as { photoUrl: string | null };
      setPhotoUrl(result.photoUrl);
      notify.success('Photo updated');
      void revalidator.revalidate();
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Your photo could not be saved.');
    } finally {
      setPhotoBusy(false);
    }
  };

  const removePhoto = async () => {
    setPhotoBusy(true);

    try {
      const response = await fetch('/api/account/photo', { method: 'DELETE' });

      if (!response.ok) {
        notify.error(await errorFrom(response, 'Your photo could not be removed. Try again.'));
        return;
      }

      setPhotoUrl(null);
      notify.success('Photo removed');
      void revalidator.revalidate();
    } catch {
      notify.error('Your photo could not be removed. Check your connection and try again.');
    } finally {
      setPhotoBusy(false);
    }
  };

  return (
    <>
      <Group title="Profile" description="How teammates see you in Devr.">
        <PhotoRow
          name={account.name}
          photoUrl={photoUrl}
          busy={photoBusy}
          onPick={(file) => void uploadPhoto(file)}
          onRemove={() => void removePhoto()}
          note="A square picture works best. Without one, your initials are shown."
        />
        <NameRow initial={account.name} onSave={saveName} />
        <div className="px-5 py-4">
          <label htmlFor={emailId} className="text-[14px] font-medium text-devr-elements-textPrimary">
            Email
          </label>
          <input id={emailId} value={account.email} readOnly className={`${inputClass} mt-2`} />
          <p className="mt-1.5 text-[13px] text-devr-elements-textSecondary">
            You sign in with this address.{' '}
            {isOwnerRole(account.role)
              ? 'You are the owner.'
              : isAdminRole(account.role)
                ? 'You are an admin.'
                : 'Ask an admin to change it.'}
          </p>
        </div>
      </Group>

      <Group title="Sign-in">
        {account.signIn ? <SignInMethods initial={account.signIn} email={account.email} /> : null}
        <Row label="Password and devices" description="Change your password or sign out other devices.">
          <a href="/team" className={secondaryButton}>
            Open
          </a>
        </Row>
        <Row label="Sign out" description="Sign out of Devr on this device.">
          <Form method="post" action="/logout" reloadDocument>
            <button type="submit" className={dangerButton}>
              <span aria-hidden="true" className="i-ph:sign-out" /> Sign out
            </button>
          </Form>
        </Row>
      </Group>

      <EmailSettings />
    </>
  );
}

function LocalAccount() {
  const localProfile = useNanoStore(profileStore);
  const [photoBusy, setPhotoBusy] = useState(false);

  const pickPhoto = async (file: File) => {
    setPhotoBusy(true);

    try {
      updateProfile({ avatar: await blobToDataUrl(await resizePhoto(file)) });
      notify.success('Photo updated');
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Your photo could not be saved.');
    } finally {
      setPhotoBusy(false);
    }
  };

  return (
    <Group title="Profile" description="Saved in this browser only.">
      <PhotoRow
        name={localProfile.username || 'You'}
        photoUrl={localProfile.avatar || null}
        busy={photoBusy}
        onPick={(file) => void pickPhoto(file)}
        onRemove={() => {
          updateProfile({ avatar: '' });
          notify.success('Photo removed');
        }}
        note="A square picture works best. Without one, your initials are shown."
      />
      <NameRow
        initial={localProfile.username}
        onSave={async (name) => {
          updateProfile({ username: name });
          notify.success('Name saved');

          return true;
        }}
      />
    </Group>
  );
}

export default function AccountSection({ account }: { account: SettingsAccount | null }) {
  return (
    <>
      <SectionHeader title="Account" description="Your name and photo, and how you sign in." />
      {account ? <TeamAccount account={account} /> : <LocalAccount />}
    </>
  );
}
