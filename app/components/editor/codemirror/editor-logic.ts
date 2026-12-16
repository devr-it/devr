/*
 * Pure decisions behind the code editor, kept apart from CodeMirror and React
 * so they can be tested on their own.
 */

/** Where a document asks the editor to be scrolled. Lines and columns count from 0. */
export interface ScrollRequest {
  top?: number;
  left?: number;
  line?: number;
  column?: number;
}

export type ScrollPlan =
  | { kind: 'none' }
  | { kind: 'cursor'; line: number; column: number }
  | { kind: 'offset'; top: number; left: number }
  | { kind: 'out-of-range'; line: number; lineCount: number };

/**
 * Decide how to honour a scroll request. A line wins over pixel offsets: it
 * moves the cursor there. A line past the end of the document is reported, not
 * clamped, so the caller can log it and leave the view alone.
 */
export function planScroll(request: ScrollRequest | undefined, lineCount: number): ScrollPlan {
  if (!request) {
    return { kind: 'none' };
  }

  if (typeof request.line === 'number') {
    const line = Math.floor(request.line);

    if (line < 0 || line >= lineCount) {
      return { kind: 'out-of-range', line, lineCount };
    }

    return { kind: 'cursor', line, column: Math.max(0, request.column ?? 0) };
  }

  if (typeof request.top === 'number' || typeof request.left === 'number') {
    return { kind: 'offset', top: request.top ?? 0, left: request.left ?? 0 };
  }

  return { kind: 'none' };
}

/** The document offset for a 0-based line and column, kept inside that line. */
export function offsetForLine(lineStart: number, lineLength: number, column: number): number {
  return lineStart + Math.min(Math.max(0, column), lineLength);
}

export const READ_ONLY_WHILE_GENERATING = 'Cannot edit file while AI response is being generated';
export const READ_ONLY_LOCKED = 'This file is locked and cannot be edited';

/**
 * Why the open file can't be typed into, or null when it can. A lock says so
 * even while the AI is busy, since the lock is the reason that outlasts it.
 */
export function readOnlyReason(options: { editable: boolean; isBinary: boolean; locked: boolean }): string | null {
  if (options.locked) {
    return READ_ONLY_LOCKED;
  }

  if (!options.editable || options.isBinary) {
    return READ_ONLY_WHILE_GENERATING;
  }

  return null;
}

/** Keys that show the read-only notice; Escape dismisses it instead. */
export function showsReadOnlyNotice(key: string): boolean {
  return key !== 'Escape';
}
