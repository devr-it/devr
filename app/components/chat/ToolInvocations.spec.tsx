import * as rtl from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolInvocations } from './ToolInvocations';
import { useToolAccessStore } from '~/lib/stores/integrations/toolAccess';
import { TOOL_EXECUTION_APPROVAL } from '~/utils/constants';

vi.mock('./Markdown', () => ({ Markdown: ({ children }: { children: string }) => <p>{children}</p> }));

type Props = ComponentProps<typeof ToolInvocations>;

/** A finished call to `name` (without the `tool-` prefix). */
const done = (name: string, toolCallId: string, input: object, output: object) =>
  ({ type: `tool-${name}`, toolCallId, state: 'output-available', input, output }) as never;

/** A call still waiting for its answer. */
const pending = (name: string, toolCallId: string, input: object = {}) =>
  ({ type: `tool-${name}`, toolCallId, state: 'input-available', input }) as never;

const timeline = (calls: Props['toolInvocations'], extra: Partial<Props> = {}) => (
  <ToolInvocations toolInvocations={calls} toolCallAnnotations={[]} addToolResult={vi.fn()} {...extra} />
);

const accessMode = (mode: 'full-access' | 'ask-for-all') => useToolAccessStore.setState({ mode });

afterEach(() => accessMode('ask-for-all'));

describe('build timeline', () => {
  it('keeps text and tool steps in order and folds consecutive reads into one group', () => {
    const steps = [
      done('workspace_read_file', 'r1', { path: '/home/project/a.ts' }, { content: 'x' }),
      done('workspace_read_file', 'r2', { path: '/home/project/b.ts' }, { content: 'x' }),
      done('workspace_write_file', 'w1', { path: '/home/project/c.ts' }, { created: true }),
    ];

    const ordered = [{ type: 'text', text: 'Looking around.' } as never, ...steps];

    rtl.render(timeline(steps, { orderedParts: ordered }));

    for (const label of ['Looking around.', 'Explored 2 reads', 'Read a.ts', 'Created c.ts']) {
      expect(rtl.screen.getByText(label)).toBeTruthy();
    }
  });

  it('with full access, approves a waiting call on its own exactly once across re-renders', () => {
    accessMode('full-access');

    const answer = vi.fn();
    const calls = [pending('search_docs', 'c1', { q: 'x' })];
    const view = rtl.render(timeline(calls, { addToolResult: answer }));

    // A fresh array with the same call must not approve it a second time.
    view.rerender(timeline([...calls], { addToolResult: answer }));

    expect(answer.mock.calls).toEqual([
      [{ tool: 'search_docs', toolCallId: 'c1', output: TOOL_EXECUTION_APPROVAL.APPROVE }],
    ]);
  });

  it('otherwise flags the waiting call for the person to approve', () => {
    accessMode('ask-for-all');
    rtl.render(timeline([pending('search_docs', 'c1')]));

    expect(rtl.screen.getByText('Approval needed')).toBeTruthy();
  });
});
