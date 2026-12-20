import { type UIMessage, isToolUIPart, lastAssistantMessageIsCompleteWithToolCalls } from 'ai';
import { getToolState, getToolOutput, getToolName } from '~/lib/common/messages/conversation';
import { TOOL_NO_EXECUTE_FUNCTION, TOOL_EXECUTION_ERROR, TOOL_EXECUTION_DENIED } from '~/utils/constants';

/* Outputs the client writes in place of a real result when a tool never ran properly. */
const FAILURE_MARKERS: readonly unknown[] = [TOOL_NO_EXECUTE_FUNCTION, TOOL_EXECUTION_ERROR, TOOL_EXECUTION_DENIED];

/* Tools whose "done" result can still describe a process that keeps going. */
const LONG_RUNNING_TOOLS = new Set(['workspace_run_command', 'workspace_get_process_output']);

type Bag = Record<string, unknown>;

const FAILED = 'output-error' as const;
const STILL_RUNNING = 'process-running' as const;
const FAILED_STATES = new Set<unknown>([FAILED, 'output-denied']);

const asBag = (value: unknown): Bag => (value !== null && typeof value === 'object' ? (value as Bag) : {});

const readString = (bag: Bag, key: string) => (typeof bag[key] === 'string' ? (bag[key] as string) : undefined);

function exitedBadly(output: Bag) {
  return output.status === 'exited' && typeof output.exitCode === 'number' && output.exitCode !== 0;
}

/**
 * Whether the client should send the conversation back after tools finished.
 * Only a step that produced at least one client-side result counts: a step where
 * every call failed validation is retried by the server inside its own budget,
 * so it must not kick off a new request here.
 */
export const shouldContinueAfterToolResults = (input: { messages: UIMessage[] }) => {
  const { messages } = input;

  if (!lastAssistantMessageIsCompleteWithToolCalls(input)) {
    return false;
  }

  const { parts } = messages[messages.length - 1];
  const lastStep = parts.findLastIndex((part) => part.type === 'step-start');

  for (const part of parts.slice(lastStep + 1)) {
    if (isToolUIPart(part) && part.providerExecuted !== true && part.state === 'output-available') {
      return true;
    }
  }

  return false;
};

/** The state a tool row shows: failures and still-running processes get their own states. */
export const getToolDisplayState = (part: unknown) => {
  const raw = getToolOutput(part);
  const output = asBag(raw);
  const stateNow = getToolState(part);

  const failed =
    FAILED_STATES.has(stateNow) ||
    [output.isError, output.blocked].includes(true) ||
    FAILURE_MARKERS.includes(raw) ||
    exitedBadly(output);

  if (failed) {
    return FAILED;
  }

  if (
    stateNow === 'output-available' &&
    output.status === 'running' &&
    LONG_RUNNING_TOOLS.has(getToolName(part) ?? '')
  ) {
    return STILL_RUNNING;
  }

  return stateNow;
};

/** A short reason for a failed tool row, or undefined when the tool did not fail. */
export const getToolDisplayError = (part: unknown): string | undefined => {
  if (getToolDisplayState(part) !== FAILED) {
    return undefined;
  }

  const raw = getToolOutput(part);
  const output = asBag(raw);
  const explained = readString(output, 'reason') ?? readString(output, 'error');

  if (explained !== undefined) {
    return explained;
  }

  if (typeof output.exitCode === 'number') {
    const code = output.exitCode;

    return `Command exited with code ${code}.`;
  }

  const errorText = readString(asBag(part), 'errorText');

  if (errorText !== undefined) {
    return errorText;
  }

  return typeof raw === 'string' ? raw : 'Tool execution failed.';
};
