/*
 * Undo and redo for visual edits. Each entry is a whole-file before/after
 * pair, so undoing is just writing the file back. A step is only replayed
 * when the file still holds the content the step left behind; if something
 * else (the AI, the code editor) changed the file since, the step is refused
 * rather than overwriting that work.
 */

export interface EditStep {
  path: string;
  before: string;
  after: string;

  /** What changed, in plain words ("Padding 4 → 6"). */
  label: string;
}

export type Replay = { ok: true; path: string; content: string; label: string } | { ok: false; reason: string };

export class EditHistory {
  #undo: EditStep[] = [];
  #redo: EditStep[] = [];
  #limit: number;

  constructor(limit = 100) {
    this.#limit = limit;
  }

  get canUndo() {
    return this.#undo.length > 0;
  }

  get canRedo() {
    return this.#redo.length > 0;
  }

  push(step: EditStep) {
    if (step.before === step.after) {
      return;
    }

    this.#undo.push(step);
    this.#undo.splice(0, Math.max(0, this.#undo.length - this.#limit));
    this.#redo = [];
  }

  /** The write that undoes the last step, given the file's current content. */
  undo(current: (path: string) => string | undefined): Replay {
    const step = this.#undo[this.#undo.length - 1];

    if (!step) {
      return { ok: false, reason: 'Nothing to undo.' };
    }

    if (current(step.path) !== step.after) {
      this.#undo = [];
      this.#redo = [];

      return { ok: false, reason: 'This file was changed somewhere else since, so the edit cannot be undone here.' };
    }

    this.#undo.pop();
    this.#redo.push(step);

    return { ok: true, path: step.path, content: step.before, label: step.label };
  }

  redo(current: (path: string) => string | undefined): Replay {
    const step = this.#redo[this.#redo.length - 1];

    if (!step) {
      return { ok: false, reason: 'Nothing to redo.' };
    }

    if (current(step.path) !== step.before) {
      this.#redo = [];
      return { ok: false, reason: 'This file was changed somewhere else since, so the edit cannot be redone here.' };
    }

    this.#redo.pop();
    this.#undo.push(step);

    return { ok: true, path: step.path, content: step.after, label: step.label };
  }

  clear() {
    this.#undo = [];
    this.#redo = [];
  }
}
