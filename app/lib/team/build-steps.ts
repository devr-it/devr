/*
 * Turns the actions of one build (files written, commands run, the dev server
 * started) into the five steps the chat shows: Plan → Files → Install → Run →
 * Verify. Pure, so it is easy to test and cheap to recompute on every update.
 */

export type StepStatus = 'pending' | 'running' | 'complete' | 'failed' | 'skipped';

export interface StepAction {
  type: string;
  status: 'pending' | 'running' | 'complete' | 'aborted' | 'failed';
  content?: string;
  filePath?: string;
  error?: string;
}

export interface BuildStep {
  key: 'plan' | 'files' | 'install' | 'run' | 'verify';
  label: string;
  status: StepStatus;
  detail: string;
}

const INSTALL =
  /\b(npm|pnpm|yarn|bun)\s+(i|install|add|ci)\b|\bpip3?\s+install\b|\buv\s+(sync|add|pip)\b|\bpoetry\s+install\b/;

export function isInstallCommand(command: string) {
  return INSTALL.test(command);
}

function combine(actions: StepAction[]): StepStatus {
  if (actions.length === 0) {
    return 'skipped';
  }

  if (actions.some((action) => action.status === 'failed')) {
    return 'failed';
  }

  if (actions.some((action) => action.status === 'running' || action.status === 'pending')) {
    return actions.some((action) => action.status !== 'pending') ? 'running' : 'pending';
  }

  if (actions.every((action) => action.status === 'aborted')) {
    return 'failed';
  }

  return 'complete';
}

export function buildSteps(input: {
  actions: StepAction[];
  closed: boolean;
  previewReady: boolean;

  /** An error the running app reported in the preview, if any. */
  previewError?: string;

  /** The click-through app test for this build, when one ran. */
  test?: { status: 'running' | 'passed' | 'failed'; detail: string };
}): BuildStep[] {
  const { actions, closed, previewReady, previewError, test } = input;
  const files = actions.filter((action) => action.type === 'file');
  const shells = actions.filter((action) => action.type === 'shell' || action.type === 'build');
  const installs = shells.filter((action) => isInstallCommand(action.content ?? ''));
  const others = shells.filter((action) => !isInstallCommand(action.content ?? ''));
  const starts = actions.filter((action) => action.type === 'start');

  const filesStatus = combine(files);

  let installStatus = combine(installs);

  const startFailed = starts.some((action) => action.status === 'failed');
  const started = starts.some((action) => action.status === 'running' || action.status === 'complete');

  let runStatus: StepStatus = startFailed || combine(others) === 'failed' ? 'failed' : started ? 'complete' : 'pending';

  if (!starts.length && closed) {
    runStatus = combine(others) === 'skipped' ? 'skipped' : combine(others);
  }

  if (installStatus === 'skipped' && !closed) {
    installStatus = 'pending';
  }

  if (runStatus === 'pending' && starts.some((action) => action.status === 'pending') && filesStatus === 'complete') {
    runStatus = 'running';
  }

  const anyFailed = [filesStatus, installStatus, runStatus].includes('failed');

  let verify: StepStatus = 'pending';

  if (anyFailed || (previewError && closed)) {
    verify = 'failed';
  } else if (previewReady && (started || runStatus === 'skipped')) {
    verify = 'complete';
  } else if (started) {
    verify = 'running';
  } else if (closed && runStatus === 'skipped') {
    verify = 'skipped';
  }

  const failedFile = files.find((action) => action.status === 'failed');
  const failedCommand = [...installs, ...others, ...starts].find((action) => action.status === 'failed');

  // The app test refines Verify once the build itself went through.
  let testDetail: string | undefined;

  if (test && !anyFailed && closed) {
    verify = test.status === 'running' ? 'running' : test.status === 'passed' ? 'complete' : 'failed';
    testDetail = test.detail;
  }

  return [
    { key: 'plan', label: 'Plan', status: 'complete', detail: 'Worked out what to build' },
    {
      key: 'files',
      label: 'Files',
      status: filesStatus === 'skipped' && !closed ? 'running' : filesStatus,
      detail: failedFile
        ? `Could not write ${failedFile.filePath}`
        : files.length
          ? `${files.length} file${files.length === 1 ? '' : 's'} ${filesStatus === 'complete' ? 'written' : 'being written'}`
          : closed
            ? 'No file changes'
            : 'Writing files',
    },
    {
      key: 'install',
      label: 'Install',
      status: installStatus,
      detail:
        installStatus === 'failed'
          ? 'Installing packages failed'
          : installStatus === 'skipped'
            ? 'No new packages'
            : installStatus === 'complete'
              ? 'Packages installed'
              : 'Installing packages',
    },
    {
      key: 'run',
      label: 'Run',
      status: runStatus,
      detail:
        runStatus === 'failed'
          ? 'A command failed'
          : runStatus === 'skipped'
            ? 'Nothing to start'
            : runStatus === 'complete'
              ? 'App is running'
              : 'Starting the app',
    },
    {
      key: 'verify',
      label: 'Verify',
      status: verify,
      detail: testDetail
        ? testDetail
        : verify === 'failed'
          ? (failedCommand?.error?.split('\n')[0] ?? previewError ?? 'Something went wrong; see the error below')
          : verify === 'complete'
            ? 'Preview is up'
            : verify === 'skipped'
              ? 'Nothing to check'
              : 'Waiting for the preview',
    },
  ];
}
