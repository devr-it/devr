import { BuildFailedError } from './build.client';
import { isReadable, userMessage } from '~/utils/userMessage';

/*
 * What Publish shows when something failed: one plain sentence. What the build
 * printed, or a technical reason from the server, is kept apart as `output`:
 * folded away under "Technical details", and what "Ask Devr to fix it" sends.
 */

export interface PublishProblem {
  message: string;

  /** The technical reason, when there is one. */
  output?: string;

  /** Something in the app itself: Devr can fix it. */
  fixable?: boolean;
}

const BUILD_PROBLEM = 'Your app could not be put together, so nothing was published. Devr can fix this for you.';

/** Server reasons about the app's files, true but not plain. */
const ABOUT_FILES = /index\.html|base64|malformed|invalid file path|duplicate file|produced no files|studio\.backend/i;

/** Wording with no meaning for the reader: a bare status or code. */
const BARE_STATUS = /request failed|\(\d{3}\)|\bHTTP \d{3}\b/i;

export function publishProblem(cause: unknown, fallback = 'Could not publish. Try again.'): PublishProblem {
  const reason = cause instanceof Error ? cause.message : '';

  if (cause instanceof BuildFailedError) {
    return { message: BUILD_PROBLEM, output: [reason, cause.output].filter(Boolean).join('\n\n'), fixable: true };
  }

  if (ABOUT_FILES.test(reason)) {
    return { message: BUILD_PROBLEM, output: reason, fixable: true };
  }

  if (BARE_STATUS.test(reason)) {
    return { message: fallback };
  }

  return { message: userMessage(cause, fallback) };
}

/** The same for a reason the server sent as text. */
export function readableReason(reason: string | undefined, fallback: string): string {
  return isReadable(reason) && !BARE_STATUS.test(reason) ? reason : fallback;
}
