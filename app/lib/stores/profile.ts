import { atom } from 'nanostores';
import { browserPreference, persistPreference } from './preferences';

type Profile = Record<'username' | 'bio' | 'avatar', string>;

const key = 'devr_profile';

function profile(value: Partial<Profile> | null): Profile {
  const avatar = typeof value?.avatar === 'string' ? value.avatar.trim() : '';
  return {
    username: typeof value?.username === 'string' ? value.username : '',
    bio: typeof value?.bio === 'string' ? value.bio : '',
    avatar: avatar.startsWith('data:image/') ? avatar : '',
  };
}

export const profileStore = atom(
  browserPreference((storage) => profile(JSON.parse(storage.getItem(key) ?? 'null')), profile(null)),
);

export function updateProfile(changes: Partial<Profile>) {
  const updated = profile({ ...profileStore.get(), ...changes });
  profileStore.set(updated);
  persistPreference(key, JSON.stringify(updated));
}
