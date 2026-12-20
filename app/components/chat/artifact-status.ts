/*
 * What a build card in the chat says: the setup card's status for a new or
 * restored project, and the headline and test state of a regular build.
 * Pure, so the card only renders it.
 */

import type { QaView } from '~/lib/stores/qa';
import type { AppTestState } from '~/lib/team/app-test';
import { summarizeAppTest } from '~/lib/team/app-test';
import type { BuildStep } from '~/lib/team/build-steps';
import { qaCounts, qaHeadline } from '~/lib/team/qa-report';

export type ActionPhase = 'pending' | 'running' | 'complete' | 'aborted' | 'failed';

export interface ActionLike {
  type: string;
  status: ActionPhase;
}

/** Why a setup card is in its state, most serious first. */
export type SetupState = 'failed' | 'interrupted' | 'empty' | 'complete' | 'running';

/*
 * A setup is done when every step finished, counting a dev server that is
 * up and running (`start` stays running for as long as the app does).
 */
export function setupState(actions: ActionLike[], closed: boolean): SetupState {
  if (actions.some((action) => action.status === 'failed')) {
    return 'failed';
  }

  if (actions.some((action) => action.status === 'aborted')) {
    return 'interrupted';
  }

  if (actions.length === 0) {
    return closed ? 'empty' : 'running';
  }

  const settled = actions.every(
    (action) => action.status === 'complete' || (action.type === 'start' && action.status === 'running'),
  );

  return settled ? 'complete' : 'running';
}

/** The icon tone the card uses for a state. */
export type Tone = 'complete' | 'failed' | 'aborted' | 'running';

export function setupTone(state: SetupState): Tone {
  return state === 'interrupted' || state === 'empty' ? 'aborted' : state;
}

const SETUP_COPY: Record<SetupState, { title: [string, string]; description: [string, string] }> = {
  // [new project, restored project]
  failed: {
    title: ['Project setup failed', 'Could not restore the project'],
    description: ['A setup step failed.', 'A setup step failed.'],
  },
  interrupted: {
    title: ['Project setup stopped', 'Project restore stopped'],
    description: ['Setup was stopped before it finished.', 'Setup was stopped before it finished.'],
  },
  empty: {
    title: ['Project setup stopped', 'Project restore stopped'],
    description: ['There was nothing to set up.', 'There was nothing to set up.'],
  },
  complete: {
    title: ['Project created', 'Project restored'],
    description: ['Starter files ready', 'Files restored from the last save'],
  },
  running: {
    title: ['Creating the project…', 'Restoring the project…'],
    description: ['Creating the starter files', 'Creating the starter files'],
  },
};

export function setupCopy(state: SetupState, restored: boolean): { title: string; description: string } {
  const which = restored ? 1 : 0;

  return { title: SETUP_COPY[state].title[which], description: SETUP_COPY[state].description[which] };
}

export const RESTORED_SETUP_ID = 'restored-project-setup';

export type BuildTest = { status: 'running' | 'passed' | 'failed'; detail: string };

/*
 * The Verify step for the latest build: the automatic app check reports
 * first; the manual click-through test otherwise.
 */
export function latestBuildTest(qa: QaView, test: AppTestState): BuildTest | undefined {
  switch (qa.status) {
    case 'planning':
      return { status: 'running', detail: 'Testing the app' };
    case 'running':
      return {
        status: 'running',
        detail: qa.total
          ? `Testing the app: ${Math.min(qa.done + 1, qa.total)} of ${qa.total} checks`
          : 'Testing the app',
      };
    case 'fixing':
    case 'done':
      return { status: qaCounts(qa.report).failed.length > 0 ? 'failed' : 'passed', detail: qaHeadline(qa.report) };
  }

  switch (test.status) {
    case 'running':
      return {
        status: 'running',
        detail: test.pages ? `Testing the app: ${test.pages} pages so far` : 'Testing the app',
      };
    case 'passed':
    case 'failed':
      return { status: test.status, detail: summarizeAppTest(test.result).detail };
    default:
      return undefined;
  }
}

/** The step the card's subtitle talks about: a failure, else what is running, else the last thing done. */
export function headlineStep(steps: BuildStep[]): BuildStep {
  return (
    steps.find((step) => step.status === 'failed') ??
    steps.find((step) => step.status === 'running') ??
    steps.findLast((step) => step.status === 'complete') ??
    steps[0]
  );
}

export const FILE_CHIP_LIMIT = 8;

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}
