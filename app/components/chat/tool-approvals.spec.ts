import { describe, expect, it } from 'vitest';
import { approvalDetail, pendingApprovals } from './tool-approvals';

const call = (name: string, id: string, state: string, input: unknown = {}) => ({
  type: `tool-${name}`,
  toolCallId: id,
  state,
  input,
});

describe('pendingApprovals', () => {
  it('lists calls with complete input and no result, across messages, in order', () => {
    const messages = [
      {
        id: 'a',
        role: 'assistant',
        parts: [{ type: 'text', text: 'hi' }, call('project_read', '1', 'input-available', { path: 'x' })],
      },
      {
        id: 'b',
        role: 'assistant',
        parts: [
          call('project_write', '2', 'input-streaming'),
          call('project_write', '3', 'output-available'),
          call('workspace_run_command', '4', 'input-available', { command: 'ls' }),
        ],
      },
    ];

    expect(pendingApprovals(messages)).toEqual([
      { id: '1', name: 'project_read', input: { path: 'x' } },
      { id: '4', name: 'workspace_run_command', input: { command: 'ls' } },
    ]);
  });

  it('never asks about tools the server runs itself', () => {
    const messages = [
      {
        role: 'assistant',
        parts: [call('build_plan', '1', 'input-available'), call('use_skill', '2', 'input-available')],
      },
    ];

    expect(pendingApprovals(messages)).toEqual([]);
  });

  it('ignores parts without a call id', () => {
    expect(pendingApprovals([{ role: 'assistant', parts: [{ type: 'tool-x', state: 'input-available' }] }])).toEqual(
      [],
    );
  });
});

describe('approvalDetail', () => {
  it('shows project paths relative to the project folder', () => {
    expect(approvalDetail('project_write', { path: '/home/project/src/a.ts' })).toBe('src/a.ts');
    expect(approvalDetail('project_write', { path: 'src/a.ts' })).toBe('src/a.ts');
  });

  it('prefixes commands with a prompt sign', () => {
    expect(approvalDetail('workspace_run_command', { command: 'npm test' })).toBe('$ npm test');
  });

  it('falls through to the next field when the path is the project itself', () => {
    expect(approvalDetail('project_search', { path: '/home/project', query: 'useState' })).toBe('useState');
  });

  it('uses the url for web tools and nothing for other inputs', () => {
    expect(approvalDetail('research_fetch', { url: 'https://example.com' })).toBe('https://example.com');
    expect(approvalDetail('x', { other: 1 })).toBeUndefined();
    expect(approvalDetail('x', 'text')).toBeUndefined();
    expect(approvalDetail('x', null)).toBeUndefined();
  });
});
