import { create } from 'zustand';

export type ToolAccessMode = 'full-access' | 'ask-for-all';

const STORAGE_KEY = 'tool_access_mode';

/*
 * By default the builder's own edits go through without a prompt, since Plan
 * mode is the place to review first. Only someone who picked "ask for all" in
 * the tool menu is asked before each change.
 */
function readSavedMode(): ToolAccessMode {
  const saved = typeof window === 'undefined' ? null : window.localStorage.getItem(STORAGE_KEY);
  return saved === 'ask-for-all' ? saved : 'full-access';
}

interface ToolAccessState {
  mode: ToolAccessMode;
  setMode: (next: ToolAccessMode) => void;
}

export const useToolAccessStore = create<ToolAccessState>()((set) => ({
  mode: readSavedMode(),
  setMode(next) {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_KEY, next);
    }

    set({ mode: next });
  },
}));
