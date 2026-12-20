import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolApprovalTray } from './ToolApprovalTray';
import { useToolAccessStore } from '~/lib/stores/integrations/toolAccess';
import { TOOL_EXECUTION_APPROVAL } from '~/utils/constants';

const waiting = (name: string, toolCallId: string, input: unknown) => ({
  id: `m-${toolCallId}`,
  role: 'assistant',
  parts: [{ type: `tool-${name}`, toolCallId, state: 'input-available', input }],
});

beforeEach(() => {
  act(() => useToolAccessStore.getState().setMode('ask-for-all'));
});

describe('ToolApprovalTray', () => {
  it('lists each waiting call with what it touches', () => {
    render(
      <ToolApprovalTray
        addToolOutput={vi.fn()}
        messages={[
          waiting('project_write', '1', { path: '/home/project/src/a.ts' }),
          waiting('workspace_run_command', '2', { command: 'npm test' }),
        ]}
      />,
    );

    expect(screen.getByRole('region', { name: 'Tool approval requests' })).toBeInTheDocument();
    expect(screen.getByText('src/a.ts')).toBeInTheDocument();
    expect(screen.getByText('$ npm test')).toBeInTheDocument();
  });

  it('answers a call once, then shows it as sending', () => {
    const addToolOutput = vi.fn();

    render(<ToolApprovalTray addToolOutput={addToolOutput} messages={[waiting('project_write', '1', {})]} />);

    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sending…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    expect(addToolOutput.mock.calls).toEqual([
      [{ tool: 'project_write', toolCallId: '1', output: TOOL_EXECUTION_APPROVAL.APPROVE }],
    ]);
  });

  it('sends the rejection text when rejected', () => {
    const addToolOutput = vi.fn();

    render(
      <ToolApprovalTray addToolOutput={addToolOutput} messages={[waiting('research_fetch', '9', { url: 'u' })]} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    expect(addToolOutput).toHaveBeenCalledWith({
      tool: 'research_fetch',
      toolCallId: '9',
      output: TOOL_EXECUTION_APPROVAL.REJECT,
    });
  });

  it('stays hidden with full access or nothing waiting', () => {
    const { rerender } = render(<ToolApprovalTray addToolOutput={vi.fn()} messages={[]} />);

    expect(screen.queryByRole('region')).toBeNull();

    act(() => useToolAccessStore.getState().setMode('full-access'));
    rerender(<ToolApprovalTray addToolOutput={vi.fn()} messages={[waiting('project_write', '1', {})]} />);

    expect(screen.queryByRole('region')).toBeNull();
  });
});
