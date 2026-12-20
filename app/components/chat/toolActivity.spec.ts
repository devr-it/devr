import type { UIMessage } from 'ai';
import { describe, expect, it } from 'vitest';
import { getToolDisplayError, getToolDisplayState, shouldContinueAfterToolResults } from './toolActivity';
import { TOOL_EXECUTION_DENIED, TOOL_EXECUTION_ERROR, TOOL_NO_EXECUTE_FUNCTION } from '~/utils/constants';

type Part = UIMessage['parts'][number];

const done = (tool: string, output: unknown, extra: Record<string, unknown> = {}) => ({
  type: `tool-${tool}`,
  toolCallId: `${tool}-id`,
  state: 'output-available',
  input: {},
  output,
  ...extra,
});

describe('getToolDisplayState', () => {
  it.each(['input-streaming', 'input-available', 'output-available'])('passes the plain %s state through', (state) => {
    expect(getToolDisplayState({ type: 'tool-workspace_read_file', state, output: { content: '' } })).toBe(state);
  });

  it('maps a v4 result invocation to output-available', () => {
    const legacy = { type: 'tool-invocation', toolInvocation: { toolName: 'x', state: 'result', result: {} } };
    expect(getToolDisplayState(legacy)).toBe('output-available');
  });

  it('is undefined for something that is not a tool part', () => {
    expect(getToolDisplayState({ type: 'text', text: 'hi' })).toBeUndefined();
    expect(getToolDisplayState(null)).toBeUndefined();
  });

  it.each([
    ['an SDK error', { state: 'output-error', errorText: 'bad input' }],
    ['a denial', { state: 'output-denied' }],
    ['an application error flag', { output: { isError: true } }],
    ['a blocked task', { output: { blocked: true } }],
    ['a failed exit', { output: { status: 'exited', exitCode: 2 } }],
  ])('treats %s as a failure', (_label, overrides) => {
    expect(getToolDisplayState({ ...done('workspace_run_command', {}), ...overrides })).toBe('output-error');
  });

  it.each([TOOL_EXECUTION_DENIED, TOOL_EXECUTION_ERROR, TOOL_NO_EXECUTE_FUNCTION])(
    'treats the legacy sentinel output %j as a failure',
    (sentinel) => {
      expect(getToolDisplayState(done('anything', sentinel))).toBe('output-error');
    },
  );

  it('treats a clean exit, and an exit code without an exited status, as success', () => {
    expect(getToolDisplayState(done('workspace_run_command', { status: 'exited', exitCode: 0 }))).toBe(
      'output-available',
    );
    expect(getToolDisplayState(done('workspace_run_command', { exitCode: 1 }))).toBe('output-available');
  });

  it.each(['workspace_run_command', 'workspace_get_process_output'])(
    'shows a running %s as a running process',
    (tool) => {
      expect(getToolDisplayState(done(tool, { status: 'running' }))).toBe('process-running');
    },
  );

  it('does not show other tools reporting "running" as a process', () => {
    expect(getToolDisplayState(done('research_fetch', { status: 'running' }))).toBe('output-available');
  });

  it('lets a failure flag win over a running status', () => {
    expect(getToolDisplayState(done('workspace_run_command', { status: 'running', isError: true }))).toBe(
      'output-error',
    );
  });
});

describe('getToolDisplayError', () => {
  it('has nothing to say about a success or a running process', () => {
    expect(getToolDisplayError(done('workspace_list_paths', { entries: [] }))).toBeUndefined();
    expect(getToolDisplayError(done('workspace_run_command', { status: 'running' }))).toBeUndefined();
  });

  it('prefers a reason, then an error, then the exit code', () => {
    const all = { blocked: true, reason: 'Needs an API key.', error: 'ignored', exitCode: 3 };
    expect(getToolDisplayError(done('build_finish', all))).toBe('Needs an API key.');
    expect(getToolDisplayError(done('workspace_run_command', { isError: true, error: 'ENOENT', exitCode: 3 }))).toBe(
      'ENOENT',
    );
    expect(getToolDisplayError(done('workspace_run_command', { status: 'exited', exitCode: 3 }))).toBe(
      'Command exited with code 3.',
    );
  });

  it('falls back to the SDK error text', () => {
    const part = { type: 'tool-workspace_read_file', state: 'output-error', errorText: 'Missing path.' };
    expect(getToolDisplayError(part)).toBe('Missing path.');
  });

  it('shows a legacy sentinel string as is', () => {
    expect(getToolDisplayError(done('x', TOOL_EXECUTION_DENIED))).toBe(TOOL_EXECUTION_DENIED);
  });

  it('has a generic message when nothing explains the failure', () => {
    expect(getToolDisplayError({ type: 'tool-x', state: 'output-denied' })).toBe('Tool execution failed.');
    expect(getToolDisplayError(done('x', { isError: true, error: 42 }))).toBe('Tool execution failed.');
  });
});

describe('shouldContinueAfterToolResults', () => {
  const reply = (...parts: Array<Record<string, unknown>>): UIMessage => ({
    id: 'r',
    role: 'assistant',
    parts: parts as Part[],
  });

  const decide = (...messages: UIMessage[]) => shouldContinueAfterToolResults({ messages });

  const browserResult = done('workspace_list_paths', { entries: [] }, { toolCallId: 'ok' });

  const rejectedCall = {
    type: 'dynamic-tool',
    toolName: 'workspace_read_file',
    toolCallId: 'bad',
    state: 'output-error',
    input: {},
    errorText: 'Missing path.',
  };

  it('continues once the browser has answered a call in the latest step', () => {
    expect(decide(reply({ type: 'step-start' }, browserResult))).toBe(true);
  });

  it('continues when a valid result shares the step with a rejected call', () => {
    expect(decide(reply(rejectedCall, browserResult))).toBe(true);
  });

  it('does not start a new request for a step that only holds rejected calls', () => {
    expect(decide(reply(browserResult, { type: 'step-start' }, rejectedCall))).toBe(false);
  });

  it('does not continue for results the server produced itself', () => {
    const serverSide = done('build_plan', { plan: {} }, { toolCallId: 'srv', providerExecuted: true });
    expect(decide(reply({ type: 'step-start' }, serverSide))).toBe(false);
  });

  it('waits while a call in the step still has no result', () => {
    const pending = { type: 'tool-workspace_run_command', toolCallId: 'p', state: 'input-available', input: {} };
    expect(decide(reply(browserResult, pending))).toBe(false);
  });

  it('does not continue after a plain text reply or a user message', () => {
    expect(decide(reply({ type: 'text', text: 'All done.' }))).toBe(false);
    expect(decide({ id: 'u', role: 'user', parts: [{ type: 'text', text: 'hi' }] })).toBe(false);
  });
});
