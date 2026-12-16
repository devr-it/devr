import { useStore } from '@nanostores/react';
import { motion } from 'framer-motion';
import { computed, map } from 'nanostores';
import { memo, useMemo, useState } from 'react';
import { CodeBlock } from './CodeBlock';
import {
  FILE_CHIP_LIMIT,
  headlineStep,
  latestBuildTest,
  plural,
  RESTORED_SETUP_ID,
  setupCopy,
  setupState,
  setupTone,
  type Tone,
} from './artifact-status';
import type { ActionState } from '~/lib/runtime/action-runner';
import { appTest } from '~/lib/stores/app-test';
import { qaView } from '~/lib/stores/qa';
import { workbenchStore as wb } from '~/lib/stores/workbench';
import { buildSteps, type BuildStep } from '~/lib/team/build-steps';
import { classNames } from '~/utils/classNames';
import { WORK_DIR } from '~/utils/constants';
import { cubicEasingFn } from '~/utils/easings';

/** Markers in a reply carry both ids; the card is looked up by the artifact's. */
type ArtifactProps = Record<'messageId' | 'artifactId', string>;

const NO_ACTIONS = map<Record<string, ActionState>>({});

/** Opens a project file (path relative to the project folder) in the Code view. */
export function openArtifactInWorkbench(filePath: string) {
  // Setting the view it already has is a no-op for the store.
  wb.currentView.set('code');
  wb.setSelectedFile(`${WORK_DIR}/${filePath}`);
}

// The commands list fades in, and each command slides up into place.
const LIST_ENTRANCE = { initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: 0.15 } };

const ROW_ENTRANCE = {
  initial: { y: 20, opacity: 0 },
  animate: { y: 0, opacity: 1 },
  transition: { ease: cubicEasingFn, duration: 0.2 },
};

const TONE_TEXT: Record<Tone | 'pending', string> = {
  pending: 'text-devr-elements-textTertiary',
  running: 'text-devr-elements-loader-progress',
  complete: 'text-devr-elements-icon-success',
  aborted: 'text-devr-elements-textSecondary',
  failed: 'text-devr-elements-icon-error',
};

const SPINNER = 'i-svg-spinners:90-ring-with-bg';

/*
 * A build card in the chat, for one artifact of the reply. The artifact id
 * comes from the message text while the artifacts map is filled by a later
 * parse pass, so for a render or two (e.g. after switching chats) there may
 * be no entry yet: then nothing is drawn.
 */
function ArtifactCard(props: ArtifactProps) {
  const artifact = useStore(wb.artifacts)[props.artifactId];
  const actionsStore = artifact?.runner.actions ?? NO_ACTIONS;
  const actions = useStore(useMemo(() => computed(actionsStore, (byId) => Object.values(byId)), [actionsStore]));

  if (!artifact) {
    return null;
  }

  if (artifact.type === 'bundled') {
    return <SetupCard actions={actions} closed={artifact.closed} restored={artifact.id === RESTORED_SETUP_ID} />;
  }

  return <BuildCard title={artifact.title} actions={actions} closed={artifact.closed} />;
}

export const Artifact = memo(ArtifactCard);

/* The card for creating or restoring a project: one status line, no timeline. */
function SetupCard({ actions, closed, restored }: { actions: ActionState[]; closed: boolean; restored: boolean }) {
  const state = setupState(actions, closed);
  const tone = setupTone(state);
  const copy = setupCopy(state, restored);

  let statusIcon = 'i-ph:warning-circle';

  if (tone === 'complete') {
    statusIcon = 'i-ph:check';
  } else if (tone === 'running') {
    statusIcon = SPINNER;
  }

  return (
    <div className="artifact flex w-full flex-col overflow-hidden rounded-[14px] border border-devr-elements-borderColor shadow-[var(--studio-shadow-sm)]">
      <button
        type="button"
        onClick={() => wb.showWorkbench.set(!wb.showWorkbench.get())}
        className="w-full bg-devr-elements-artifacts-background px-5 py-3.5 text-left hover:bg-devr-elements-artifacts-backgroundHover"
      >
        <div className="text-sm font-medium leading-5 text-devr-elements-textPrimary">{copy.title}</div>
        <div className="mt-0.5 text-xs text-devr-elements-textSecondary">Open the code and preview</div>
      </button>
      <div className="flex items-center gap-1.5 border-t border-devr-elements-artifacts-borderColor bg-devr-elements-actions-background p-5">
        <span aria-hidden="true" className={`text-lg ${TONE_TEXT[tone]} ${statusIcon}`} />
        <div className="text-sm font-medium leading-5 text-devr-elements-textPrimary">{copy.description}</div>
      </div>
    </div>
  );
}

const STEP_ICON: Record<BuildStep['status'], string> = {
  complete: 'i-ph:check-bold',
  running: SPINNER,
  pending: '',
  failed: 'i-ph:x-bold',
  skipped: 'i-ph:minus-bold',
};

const STEP_BADGE: Record<BuildStep['status'], string> = {
  complete: 'border-transparent bg-accent-500 text-onaccent',
  failed: 'border-transparent bg-devr-elements-icon-error text-white',
  running: 'border-devr-elements-textPrimary text-devr-elements-textPrimary',
  pending: 'border-devr-elements-borderColor text-devr-elements-textTertiary',
  skipped: 'border-devr-elements-borderColor text-devr-elements-textTertiary',
};

function StepTrack({ steps }: { steps: BuildStep[] }) {
  return (
    <ol className="flex items-center px-4 pb-3.5" aria-label="Build progress">
      {steps.map((step, index) => {
        const last = index === steps.length - 1;
        const quiet = step.status === 'pending' || step.status === 'skipped';
        const badge = `flex h-6 w-6 items-center justify-center rounded-full border text-[11px] ${STEP_BADGE[step.status]}`;
        const labelInk = quiet ? 'text-devr-elements-textTertiary' : 'text-devr-elements-textPrimary';

        const connectorFill =
          step.status === 'complete' ? 'bg-devr-elements-textPrimary' : 'bg-devr-elements-borderColor';

        return (
          <li key={step.key} className={classNames('flex items-start', !last && 'flex-1')}>
            <div className="flex flex-col items-center gap-1" title={`${step.label}: ${step.detail}`}>
              <span className={badge}>
                {STEP_ICON[step.status] ? (
                  <span className={STEP_ICON[step.status]} />
                ) : (
                  <span className="text-[10px]">{index + 1}</span>
                )}
              </span>
              <span className={`whitespace-nowrap text-[11px] ${labelInk}`}>{step.label}</span>
            </div>
            {last ? null : <span className={`mx-1.5 mt-3 h-px flex-1 ${connectorFill}`} />}
          </li>
        );
      })}
    </ol>
  );
}

const CHIP_BASE =
  'inline-flex max-w-full items-center gap-1 truncate rounded-[8px] border px-2 py-0.5 font-mono text-[11.5px]';

const CHIP_FAILED = 'border-devr-elements-icon-error text-devr-elements-icon-error';

const CHIP_NORMAL =
  'border-devr-elements-borderColor bg-devr-elements-background-depth-2 text-devr-elements-textSecondary hover:text-devr-elements-textPrimary';

function FileChips({ files }: { files: ActionState[] }) {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? files : files.slice(0, FILE_CHIP_LIMIT);

  return (
    <div className="flex flex-wrap gap-1.5 border-t border-devr-elements-borderColor px-4 py-3">
      {shown.map((action, index) => {
        const path = action.type === 'file' ? action.filePath : '';
        const look = action.status === 'failed' ? CHIP_FAILED : CHIP_NORMAL;

        return (
          <button
            key={`${path}-${index}`}
            type="button"
            title={`Open ${path}`}
            onClick={() => openArtifactInWorkbench(path)}
            className={`${CHIP_BASE} ${look}`}
          >
            {action.status === 'running' && <span className={classNames(SPINNER, 'text-[11px]')} />}
            {path}
          </button>
        );
      })}
      {!showAll && files.length > FILE_CHIP_LIMIT && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="bg-transparent px-1 text-[11.5px] text-devr-elements-textTertiary hover:text-devr-elements-textPrimary"
        >
          +{files.length - FILE_CHIP_LIMIT} more
        </button>
      )}
    </div>
  );
}

function commandIcon(action: ActionState): string {
  switch (action.status) {
    case 'running':
      return action.type === 'start' ? 'i-ph:terminal-window-duotone' : SPINNER;
    case 'pending':
      return 'i-ph:circle-duotone';
    case 'complete':
      return 'i-ph:check';
    default:
      return 'i-ph:x';
  }
}

/* The commands a build ran, with their text, inside the collapsed "N commands" section. */
function CommandList({ commands }: { commands: ActionState[] }) {
  return (
    <motion.ul className="list-none space-y-2.5" {...LIST_ENTRANCE}>
      {commands.map((action, index) => (
        <motion.li key={index} {...ROW_ENTRANCE}>
          <div className="flex gap-1.5 items-center text-sm">
            <span aria-hidden="true" className={classNames('text-lg', TONE_TEXT[action.status], commandIcon(action))} />
            {action.type === 'start' ? (
              <button
                type="button"
                onClick={() => wb.currentView.set('preview')}
                className="flex min-h-[28px] w-full items-center bg-transparent text-left"
              >
                Started the app
              </button>
            ) : (
              <span className="flex min-h-[28px] w-full items-center">Ran a command</span>
            )}
          </div>
          <CodeBlock
            className={classNames('mt-1 text-xs', index < commands.length - 1 && 'mb-3.5')}
            code={action.content}
            language="shell"
            disableCopy
          />
        </motion.li>
      ))}
    </motion.ul>
  );
}

/* A regular build: Plan → Files → Install → Run → Verify, with the files and commands behind it. */
const BuildCard = memo(({ title, actions, closed }: { title: string; actions: ActionState[]; closed: boolean }) => {
  const previews = useStore(wb.previews);
  const alert = useStore(wb.alert);
  const artifacts = useStore(wb.artifacts);
  const qa = useStore(qaView);
  const testState = useStore(appTest);

  // The preview's errors and the app check belong to the newest build only.
  const isLatest = Object.values(artifacts).at(-1)?.title === title;
  const test = isLatest ? latestBuildTest(qa, testState) : undefined;

  const previewError =
    isLatest && !test && alert?.source === 'preview' ? `The app shows an error: ${alert.description}` : undefined;

  const steps = buildSteps({ actions, closed, previewReady: previews.length > 0, previewError, test });
  const headline = headlineStep(steps);

  const headlineInk =
    headline.status === 'failed' ? 'text-devr-elements-icon-error' : 'text-devr-elements-textSecondary';

  const files = actions.filter((action) => action.type === 'file');
  const commands = actions.filter((action) => action.type === 'shell' || action.type === 'start');

  return (
    <div className="artifact w-full overflow-hidden rounded-[14px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[var(--studio-shadow-sm)]">
      <div className="flex items-start gap-3 px-4 pb-3 pt-3.5">
        <div className="flex-1 min-w-0">
          <div className="truncate text-[14px] font-medium text-devr-elements-textPrimary">{title}</div>
          <div className={`mt-0.5 truncate text-[12.5px] ${headlineInk}`}>
            {headline.label}: {headline.detail}
          </div>
        </div>
        <button
          type="button"
          onClick={() => wb.showWorkbench.set(true)}
          className="shrink-0 rounded-full border border-devr-elements-borderColor bg-transparent px-2.5 py-1 text-[12px] text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
        >
          Open preview
        </button>
      </div>
      <StepTrack steps={steps} />
      {files.length > 0 && <FileChips files={files} />}
      {commands.length === 0 ? null : (
        <details className="group border-t border-devr-elements-borderColor">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 px-4 py-2.5 text-[12px] text-devr-elements-textTertiary hover:text-devr-elements-textPrimary">
            <span className="i-ph:caret-right transition-transform group-open:rotate-90" />
            {plural(commands.length, 'command')}
          </summary>
          <div className="px-4 pb-3">
            <CommandList commands={commands} />
          </div>
        </details>
      )}
    </div>
  );
});
