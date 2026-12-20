import type { AnyMessage } from '~/lib/common/messages/conversation';
import { getAgentLoopProgress } from '~/lib/common/planning/agentLoop';
import type { MemoryTask } from '~/lib/team/project-memory';

/*
 * The task strip's list. devr.md's "## Tasks" checklist is the project's
 * own list, but the AI may tick it late. While a build runs, the agent's
 * recorded plan and the evidence in the conversation (app started, checks
 * passed, completion accepted) give progress that moves as the work happens.
 */

export interface StripTask {
  text: string;
  done: boolean;
}

export interface StripProgress {
  source: 'memory' | 'plan';
  tasks: StripTask[];
}

/** Milestones of the current request's build, from its plan and tool evidence; null when no plan is recorded. */
export function planTasks(messages: AnyMessage[]): { tasks: StripTask[]; finished: boolean } | null {
  const progress = getAgentLoopProgress(messages, true);
  const plan = progress.plan;

  if (!plan) {
    return null;
  }

  const finished = progress.status === 'ready';
  const tested = progress.tested || finished;

  const tasks: StripTask[] = [
    { text: 'Plan the app', done: true },
    ...(plan.requiresPreview
      ? [{ text: 'Show the app in the preview', done: progress.previewReady || progress.ran || finished }]
      : []),
    { text: plan.goal, done: progress.edited && tested },
    { text: 'Check that it works', done: tested },
    { text: 'Confirm every goal is met', done: finished },
  ];

  return { tasks, finished };
}

function fraction(tasks: StripTask[]) {
  return tasks.length === 0 ? 0 : tasks.filter((task) => task.done).length / tasks.length;
}

/** What the strip shows: the project's checklist, or the live build plan when the checklist lags behind. */
export function stripProgress(memoryTasks: MemoryTask[], messages: AnyMessage[]): StripProgress | null {
  const plan = planTasks(messages);

  const memoryLags =
    plan &&
    !plan.finished &&
    (memoryTasks.length === 0 ||
      memoryTasks.every((task) => task.done) ||
      fraction(memoryTasks) < fraction(plan.tasks));

  if (plan && (memoryLags || memoryTasks.length === 0)) {
    return { source: 'plan', tasks: plan.tasks };
  }

  return memoryTasks.length > 0 ? { source: 'memory', tasks: memoryTasks } : null;
}
