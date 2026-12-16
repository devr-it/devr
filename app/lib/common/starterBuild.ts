import { taskAnchorIndex } from './agentLoop';
import {
  getMessageFlags,
  getMessageParts,
  getMessageText,
  getToolName,
  getToolOutput,
  getToolState,
  type AnyMessage,
} from '~/lib/persistence/messageMigration';

/*
 * After a starter template is imported, a hidden kickoff turn asks the model
 * to build what the person originally requested. This module reads the tool
 * evidence in the transcript to tell whether that build has actually happened
 * (files changed and a preview running) and steers the next model step.
 */

export const STARTER_BUILD_FLAG = 'starter-build';
export const MAX_STARTER_BUILD_STEPS = 12;

/** Kickoff text sent by older clients before the flag existed. */
const OLD_KICKOFF_PHRASE = 'Now that the Template is imported please continue with my original request';

const EDIT_RESULT_KEY = new Map<string, 'written' | 'patched'>([
  ['project_write_file', 'written'],
  ['project_patch_file', 'patched'],
  ['project_replace_lines', 'patched'],
]);

const PREVIEW_TOOLS = new Set(['project_run_command', 'project_get_process_output']);

type StarterStatus = 'inactive' | 'denied' | 'ready' | 'limited' | 'pending';

interface StarterProgress {
  status: StarterStatus;
  edited: boolean;
  previewReady: boolean;
  steps: number;
}

function isStarterKickoff(message: AnyMessage | undefined): message is AnyMessage {
  if (!message) {
    return false;
  }

  return getMessageFlags(message).includes(STARTER_BUILD_FLAG) || getMessageText(message).includes(OLD_KICKOFF_PHRASE);
}

function succeeded(state: string | undefined, output: Record<string, unknown> | undefined) {
  if (state !== 'output-available' || !output || output.isError === true) {
    return false;
  }

  return typeof output.exitCode !== 'number' || output.exitCode === 0;
}

/** Reads the starter build's state from the turns after its kickoff (auto-continues count as the same build). */
export function getStarterBuildProgress(messages: AnyMessage[]): StarterProgress {
  const anchor = taskAnchorIndex(messages);

  if (!isStarterKickoff(messages[anchor])) {
    return { status: 'inactive', edited: false, previewReady: false, steps: 0 };
  }

  const tally = { edited: false, previewReady: false, denied: false, steps: 0 };

  for (const message of messages.slice(anchor + 1)) {
    if (message.role !== 'assistant') {
      continue;
    }

    const parts = getMessageParts(message) ?? [];
    const toolParts = parts.filter((part) => getToolName(part) !== undefined);
    const stepMarkers = parts.filter((part) => part.type === 'step-start').length;

    // Older transcripts have no step markers; a reply with tool calls is then one step.
    tally.steps += stepMarkers > 0 ? stepMarkers : Math.min(toolParts.length, 1);

    for (const part of toolParts) {
      const tool = getToolName(part) as string;
      const state = getToolState(part);
      const output = getToolOutput(part) as Record<string, unknown> | undefined;

      if (state === 'output-denied' || output?.denied === true) {
        tally.denied = true;
      }

      if (!succeeded(state, output)) {
        continue;
      }

      const editKey = EDIT_RESULT_KEY.get(tool);

      if (editKey && output?.[editKey] === true) {
        tally.edited = true;
      }

      if (PREVIEW_TOOLS.has(tool) && output?.previewReady === true) {
        tally.previewReady = true;
      }
    }
  }

  let status: StarterStatus = 'pending';

  if (tally.denied) {
    status = 'denied';
  } else if (tally.edited && tally.previewReady) {
    status = 'ready';
  } else if (tally.steps >= MAX_STARTER_BUILD_STEPS) {
    status = 'limited';
  }

  return { status, edited: tally.edited, previewReady: tally.previewReady, steps: tally.steps };
}

/** Unfinished builds must call a tool; an exhausted budget may not; otherwise the model chooses. */
export function getStarterBuildToolChoice(progress: StarterProgress): 'required' | 'none' | 'auto' {
  switch (progress.status) {
    case 'pending':
      return 'required';
    case 'limited':
      return 'none';
    default:
      return 'auto';
  }
}

/** Extra system guidance for the current starter state; empty when nothing needs saying. */
export function getStarterBuildInstructions(progress: StarterProgress): string {
  const yesNo = (value: boolean) => (value ? 'yes' : 'no');

  switch (progress.status) {
    case 'inactive':
    case 'ready':
      return '';

    case 'denied':
      return 'The user declined a tool operation. Honour that choice, and tell them plainly which parts are still unfinished.';

    case 'limited':
      return [
        `This starter build has used its ${MAX_STARTER_BUILD_STEPS}-step limit.`,
        'Stop using tools now and describe, in plain words, what really got done and what is still unfinished.',
        'Devr continues on its own, so do not ask the person to type or reply anything to keep going.',
        'Do not claim the requested app is complete.',
      ].join(' ');

    default:
      return [
        'The imported starter is just the base project; the original build request has not been delivered yet.',
        `Confirmed project changes: ${yesNo(progress.edited)}. Confirmed running preview: ${yesNo(progress.previewReady)}.`,
        [
          'Keep implementing the original request with the available tools.',
          'Describing a plan is not progress, so make a real tool call in this reply.',
          'Start the app early, straight after planning: install dependencies when needed and launch the dev server,',
          'then go on building while it runs so the preview grows with the app; read the process output until previewReady is true.',
          'Reuse the existing process ID while it is still running instead of starting another install or server.',
          `You have at most ${MAX_STARTER_BUILD_STEPS - progress.steps} model steps remaining for this starter build.`,
        ].join(' '),
      ].join('\n');
  }
}
