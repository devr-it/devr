import type { UIMessage } from 'ai';
import { describe as group, expect as want, it as check } from 'vitest';
import { prepareModelMessages } from './model-messages';

const said = (id: string, text: string): UIMessage => ({ id, role: 'user', parts: [{ type: 'text', text }] });

function toolTurn(n: number): UIMessage {
  return {
    id: `turn-${n}`,
    role: 'assistant',
    parts: [
      {
        type: 'tool-workspace_read_file',
        toolCallId: `read-${n}`,
        state: 'output-available',
        input: { path: `src/file${n}.ts` },
        output: { text: `export const value${n} = ${n};` },
      },
    ],
  };
}

group('prepareModelMessages', () => {
  check('turns back-to-back finished tool turns into call/result pairs even with no text around them', async () => {
    const prepared = await prepareModelMessages([toolTurn(1), toolTurn(2), toolTurn(3), toolTurn(4)]);

    want(prepared.map(({ role }) => role).join(' ')).toBe(
      'assistant tool assistant tool assistant tool assistant tool',
    );

    const firstCall = (prepared[0].content as Array<Record<string, unknown>>)[0];
    want(firstCall).toMatchObject({ type: 'tool-call', toolCallId: 'read-1', toolName: 'workspace_read_file' });

    const lastResult = (prepared[7].content as Array<Record<string, unknown>>)[0];
    want(lastResult).toMatchObject({ type: 'tool-result', toolCallId: 'read-4', toolName: 'workspace_read_file' });
  });

  check('keeps the question and leaves out assistant turns that have nothing in them', async () => {
    const prepared = await prepareModelMessages([
      said('q', 'Build me a todo app'),
      { id: 'blank', role: 'assistant', parts: [] },
    ]);

    want(prepared).toStrictEqual([{ role: 'user', content: [{ type: 'text', text: 'Build me a todo app' }] }]);
  });

  check('forgets a tool call that never got a result, so the next request is valid on its own', async () => {
    const prepared = await prepareModelMessages([
      said('q1', 'Install the deps'),
      {
        id: 'cut-off',
        role: 'assistant',
        parts: [
          {
            type: 'tool-workspace_run_command',
            toolCallId: 'never-finished',
            state: 'input-available',
            input: { command: 'pnpm install' },
          },
        ],
      },
      said('q2', 'Try again please'),
    ]);

    want(prepared.map(({ role }) => role)).toStrictEqual(['user', 'user']);
    want(JSON.stringify(prepared).includes('never-finished')).toBe(false);
  });

  check('keeps an assistant text reply between two questions as plain text', async () => {
    const prepared = await prepareModelMessages([
      said('q1', 'hello'),
      { id: 'r1', role: 'assistant', parts: [{ type: 'text', text: 'Hi! What shall we build?' }] },
      said('q2', 'a timer'),
    ]);

    want(prepared.map(({ role }) => role)).toStrictEqual(['user', 'assistant', 'user']);
    want(JSON.stringify(prepared[1].content)).toContain('Hi! What shall we build?');
  });
});
