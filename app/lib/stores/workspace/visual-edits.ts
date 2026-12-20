import { atom } from 'nanostores';
import { filePathAttribute } from '~/utils/zip-entries';

/*
 * Visual edits are ordinary file changes. Each one is announced here so the
 * Changes view can list it, and after a pause in editing the edited files
 * become one checkpoint in the chat (the chat listens for the event below),
 * which makes them restorable like any other change.
 */

export interface VisualFileChange {
  path: string;
  before: string;
  after: string;
  label: string;
  at: number;
}

/** The latest visual edit (the Changes view folds these into its history). */
export const visualFileChange = atom<VisualFileChange | null>(null);

export const VISUAL_CHECKPOINT_EVENT = 'studio:visual-checkpoint';

export interface VisualCheckpointDetail {
  /** Edited files, path → content at checkpoint time. */
  files: Record<string, string>;

  /** What changed, in plain words, oldest first. */
  labels: string[];
}

const PAUSE_MS = 2500;

let pending: { paths: Set<string>; labels: string[] } = { paths: new Set(), labels: [] };
let timer: ReturnType<typeof setTimeout> | undefined;
let readFile: (path: string) => string | undefined = () => undefined;

/** Records one visual edit and (re)starts the pause before the checkpoint. */
export function recordVisualChange(change: Omit<VisualFileChange, 'at'>, read: (path: string) => string | undefined) {
  visualFileChange.set({ ...change, at: Date.now() });
  pending.paths.add(change.path);
  pending.labels.push(change.label);
  readFile = read;

  clearTimeout(timer);
  timer = setTimeout(flushVisualCheckpoint, PAUSE_MS);
}

/** Turns the pending edits into a checkpoint now (also when edit mode ends). */
export function flushVisualCheckpoint() {
  clearTimeout(timer);
  timer = undefined;

  if (pending.paths.size === 0 || typeof document === 'undefined') {
    return;
  }

  const files: Record<string, string> = {};

  for (const path of pending.paths) {
    const content = readFile(path);

    if (content !== undefined) {
      files[path] = content;
    }
  }

  const detail: VisualCheckpointDetail = { files, labels: pending.labels };
  pending = { paths: new Set(), labels: [] };

  if (Object.keys(files).length) {
    document.dispatchEvent(new CustomEvent<VisualCheckpointDetail>(VISUAL_CHECKPOINT_EVENT, { detail }));
  }
}

/** The chat messages that record a checkpoint: a hidden note for the AI and a "Visual edits" change card. */
export function checkpointTexts(detail: VisualCheckpointDetail, workDir: string) {
  const labels = [...new Set(detail.labels)];

  const summary =
    labels.length > 6 ? `${labels.slice(0, 6).join('; ')}; and ${labels.length - 6} more` : labels.join('; ');

  const actions = Object.entries(detail.files)
    .filter(([, content]) => !/<\/devr(Action|Artifact)\b/i.test(content))
    .map(([path, content]) => {
      const relative = path.startsWith(`${workDir}/`) ? path.slice(workDir.length + 1) : path;
      return `<devrAction type="file" ${filePathAttribute(relative)}>\n${content}\n</devrAction>`;
    });

  return {
    note: `I changed the app in the visual editor (already saved to the files): ${summary}.`,
    reply: `Saved your visual edits: ${summary}.\n\n<devrArtifact id="visual-edits-${Date.now()}" title="Visual edits">\n${actions.join('\n')}\n</devrArtifact>`,
  };
}
