import type { ActionAlert } from '~/types/actions';

/*
 * Wording for the card that appears above the composer when a command or the
 * running preview reports a problem. Kept free of React so the copy rules can
 * be checked in plain node specs.
 */

export interface ProblemCardCopy {
  heading: string;
  explanation: string;

  /** False while Devr is already repairing it by itself: nothing to approve. */
  offerFix: boolean;
}

const AUTO_REPAIR_PREFIX = 'Devr is fixing';
const APP_TEST_PREFIX = 'The app test';

export function problemCardCopy(alert: Pick<ActionAlert, 'title' | 'source'>, autoNote?: string): ProblemCardCopy {
  const fromPreview = alert.source === 'preview';

  // App-test reports already carry a precise heading of their own.
  let heading: string;

  if (alert.title.startsWith(APP_TEST_PREFIX)) {
    heading = alert.title;
  } else {
    heading = fromPreview ? 'The preview shows an error' : 'A command failed';
  }

  const where = fromPreview ? 'while running in the preview' : 'while building the app';
  const subject = fromPreview ? 'The app hit an error' : 'A command failed';

  return {
    heading,
    explanation: autoNote ?? `${subject} ${where}. Devr can find the cause and fix it.`,
    offerFix: !autoNote?.startsWith(AUTO_REPAIR_PREFIX),
  };
}

/** The chat message sent when the person presses "Fix it". */
export function repairRequest(alert: Pick<ActionAlert, 'content' | 'source'>): string {
  const fromPreview = alert.source === 'preview';
  const label = fromPreview ? 'preview' : 'terminal';
  const fence = fromPreview ? 'js' : 'sh';

  return ['*Fix this ' + label + ' error* ', '```' + fence, alert.content, '```', ''].join('\n');
}
