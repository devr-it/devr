import { create } from 'zustand';
import { browserPreference, persistPreference } from '~/lib/stores/preferences';

export type ToolAccessMode = 'full-access' | 'ask-for-all';
type Access = { mode: ToolAccessMode; setMode(value: ToolAccessMode): void };

const key = 'tool_access_mode';

/*
 * A missing preference uses the existing default. If browser storage is
 * inaccessible the user's saved approval choice cannot be verified.
 */
const mode =
  typeof window === 'undefined'
    ? 'full-access'
    : browserPreference<ToolAccessMode>(
        (storage) => (storage.getItem(key) === 'ask-for-all' ? 'ask-for-all' : 'full-access'),
        'ask-for-all',
      );
export const useToolAccessStore = create<Access>((set) => ({
  mode,
  setMode(value) {
    set({ mode: value });
    persistPreference(key, value);
  },
}));
