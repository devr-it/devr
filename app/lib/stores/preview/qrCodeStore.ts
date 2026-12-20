import { atom } from 'nanostores';

export const expoUrlAtom = atom<string | null>(null);

export function clearMobilePreview() {
  expoUrlAtom.set(null);
}
