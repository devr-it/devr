import { atom } from 'nanostores';

/*
 * The name, bio and photo of someone using Devr without a team, kept only in
 * this browser. When there is no photo the interface draws their initials.
 */
interface Profile {
  username: string;
  bio: string;
  avatar: string;
}

const STORAGE_KEY = 'devr_profile';
const blank: Profile = { username: '', bio: '', avatar: '' };
const inBrowser = typeof window !== 'undefined';

/** A photo counts only when the person uploaded it (a data URL); older stock picture links are ignored. */
const uploadedPhoto = (raw: unknown) =>
  typeof raw === 'string' && raw.trim().startsWith('data:image/') ? raw.trim() : '';

function readSaved(): Profile {
  const text = inBrowser ? localStorage.getItem(STORAGE_KEY) : null;

  if (!text) {
    return { ...blank };
  }

  try {
    const saved: Partial<Profile> = JSON.parse(text);

    return { username: saved.username ?? '', bio: saved.bio ?? '', avatar: uploadedPhoto(saved.avatar) };
  } catch (cause) {
    console.error('Saved profile could not be read:', cause);

    return { ...blank };
  }
}

export const profileStore = atom<Profile>(readSaved());

/** Merges the changes in and writes the result back to this browser. */
export function updateProfile(changes: Partial<Profile>) {
  const next = { ...profileStore.get(), ...changes };
  profileStore.set(next);

  if (inBrowser) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  }
}
