import { useStore } from '@nanostores/react';
import { useEffect, useMemo, useReducer } from 'react';
import type { AnyMessage } from '~/lib/common/messages/conversation';
import { currentBuildTask } from '~/lib/stores/preview/dev-server';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import { stripProgress } from '~/lib/team/build-progress';
import { MEMORY_PATH, parseTasks, readMemory } from '~/lib/team/project-memory';
import { classNames } from '~/utils/classNames';

/*
 * The agent's task list, read live from the "## Tasks" checklist in
 * devr.md: it fills in as the AI writes the file during a build. When the
 * checklist lags behind a running build, the strip follows the agent's own
 * plan and what the conversation shows it has done (see build-progress.ts).
 */

/** Only the most recent tasks are shown; older ones scroll out of the memory file's list. */
const RECENT_TASKS = 15;

type Progress = NonNullable<ReturnType<typeof stripProgress>>;
type Task = Progress['tasks'][number];

function TaskLine({ task }: { task: Task }) {
  const mark = task.done
    ? 'i-ph:check-circle-fill text-devr-elements-textPrimary'
    : 'i-ph:circle text-devr-elements-textTertiary';

  const label = task.done ? 'text-devr-elements-textSecondary line-through' : 'text-devr-elements-textPrimary';

  return (
    <li className="flex items-start gap-2">
      <span className={`mt-0.5 shrink-0 text-[14px] ${mark}`} />
      <span className={label}>{task.text}</span>
    </li>
  );
}

function sourceNote(progress: Progress) {
  if (progress.source === 'plan') {
    return 'From the plan for this request, as the work happens';
  }

  return `From ${MEMORY_PATH.replace('/home/project/', '')}, the project memory`;
}

interface TaskStripProps {
  isStreaming: boolean;
  messages?: readonly AnyMessage[];
}

export function TaskStrip({ isStreaming: building, messages }: TaskStripProps) {
  const projectFiles = useStore(workbenchStore.files);
  const [expanded, toggle] = useReducer((open: boolean) => !open, false);
  const memoryText = readMemory(projectFiles);

  const progress = useMemo(
    () => stripProgress(parseTasks(memoryText).slice(-RECENT_TASKS), [...(messages ?? [])]),
    [memoryText, messages],
  );

  const tasks = progress?.tasks ?? [];
  const upNext = tasks.find((task) => !task.done)?.text;

  // While the first screen is built, the preview shows which task is under way.
  useEffect(() => {
    currentBuildTask.set(building ? upNext : undefined);
  }, [building, upNext]);

  useEffect(() => () => currentBuildTask.set(undefined), []);

  if (!progress || !tasks.length) {
    return null;
  }

  const finished = tasks.reduce((count, task) => count + (task.done ? 1 : 0), 0);
  const share = `${Math.round((finished / tasks.length) * 100)}%`;
  const leadIcon = building && upNext ? 'i-svg-spinners:90-ring-with-bg' : 'i-ph:list-checks';

  return (
    <div className="rounded-[14px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 text-[13px]">
      <button
        type="button"
        aria-expanded={expanded}
        className="flex w-full items-center gap-2.5 bg-transparent px-3.5 py-2.5 text-left"
        onClick={toggle}
      >
        <span className={`text-[15px] text-devr-elements-textSecondary ${leadIcon}`} />
        <strong className="font-medium text-devr-elements-textPrimary">
          Tasks {finished}/{tasks.length}
        </strong>
        <span className="min-w-0 flex-1 truncate text-devr-elements-textSecondary">{upNext ?? 'All done'}</span>
        <span className="h-1 w-16 overflow-hidden rounded-full bg-devr-elements-background-depth-3">
          <span className="block h-full rounded-full bg-accent-500 transition-all" style={{ width: share }} />
        </span>
        <span
          className={classNames('text-devr-elements-textTertiary', expanded ? 'i-ph:caret-up' : 'i-ph:caret-down')}
        />
      </button>
      {expanded ? (
        <ul className="max-h-56 space-y-1 overflow-y-auto border-t border-devr-elements-borderColor px-3.5 py-2.5">
          {tasks.map((task, position) => (
            <TaskLine key={`${position}:${task.text}`} task={task} />
          ))}
          <li className="pt-1 text-[11.5px] text-devr-elements-textTertiary">{sourceNote(progress)}</li>
        </ul>
      ) : null}
    </div>
  );
}
