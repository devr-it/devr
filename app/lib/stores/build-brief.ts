import { atom } from 'nanostores';
import { DEFAULT_BRIEF, parseBrief, type BuildBrief } from '~/lib/team/build-brief';

const KEY = 'devr_build_brief';

function load(): BuildBrief {
  if (import.meta.env.SSR) {
    return DEFAULT_BRIEF;
  }

  try {
    return parseBrief(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return DEFAULT_BRIEF;
  }
}

/** Stack and MVP choice from the start screen; remembered for the next project. */
export const buildBriefStore = atom<BuildBrief>(load());

export function setBuildBrief(patch: Partial<BuildBrief>) {
  const next = { ...buildBriefStore.get(), ...patch };
  buildBriefStore.set(next);

  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Private mode: keep it for this tab only.
  }
}
