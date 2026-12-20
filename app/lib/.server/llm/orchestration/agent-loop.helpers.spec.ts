import { describe, expect, it } from 'vitest';
import { criteriaReportProblems, stepsAsMessages } from './agent-loop';

describe('criteria report problems', () => {
  const planned = [{ id: 'a' }, { id: 'b' }];

  it('accepts a report of every planned criterion once', () => {
    expect(criteriaReportProblems(planned, [{ id: 'b' }, { id: 'a' }])).toEqual([]);
  });

  it('names duplicates, missing and unplanned criteria', () => {
    expect(criteriaReportProblems(planned, [{ id: 'a' }, { id: 'a' }, { id: 'c' }])).toEqual([
      'Report each planned criterion exactly once.',
      'Report planned criterion b by its exact ID.',
      'Criterion c is not in the recorded plan.',
    ]);
  });
});

describe('SDK steps as messages', () => {
  it('marks answered, invalid and waiting calls', () => {
    const [message] = stepsAsMessages([
      {
        toolCalls: [
          { toolName: 'workspace_read_file', toolCallId: 'r', input: { path: 'a' } },
          { toolName: 'workspace_patch_file', toolCallId: 'p', input: {}, invalid: true },
          { toolName: 'workspace_run_command', toolCallId: 'c', input: {} },
        ],
        toolResults: [{ toolCallId: 'r', output: { content: 'x' } }],
      },
    ]);

    expect(message).toEqual({
      role: 'assistant',
      parts: [
        { type: 'step-start' },
        {
          type: 'tool-workspace_read_file',
          toolCallId: 'r',
          input: { path: 'a' },
          state: 'output-available',
          output: { content: 'x' },
        },
        { type: 'tool-workspace_patch_file', toolCallId: 'p', input: {}, state: 'output-error', output: undefined },
        { type: 'tool-workspace_run_command', toolCallId: 'c', input: {}, state: 'input-available', output: undefined },
      ],
    });
  });
});
