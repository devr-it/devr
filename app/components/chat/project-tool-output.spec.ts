import { describe, expect, it } from 'vitest';
import {
  asToolArguments,
  errorOutput,
  isProjectTool,
  REJECTED_OUTPUT,
  routeToolAnswer,
  timingNote,
  toolOutputFromMcp,
} from './project-tool-output';
import { PROJECT_TOOL_NAMES } from '~/lib/common/tools/projectMcp.tools';
import { TOOL_EXECUTION_APPROVAL } from '~/utils/constants';

const projectTool = PROJECT_TOOL_NAMES[0];

const route = (over: Partial<Parameters<typeof routeToolAnswer>[0]>) =>
  routeToolAnswer({
    tool: projectTool,
    output: TOOL_EXECUTION_APPROVAL.APPROVE,
    serverTool: false,
    alreadyRunning: false,
    ...over,
  });

describe('routing tool answers', () => {
  it('knows the project tools', () => {
    expect(PROJECT_TOOL_NAMES.every(isProjectTool)).toBe(true);
    expect(isProjectTool('mcp_other')).toBe(false);
  });

  it('leaves server-run tools to the server', () => {
    expect(route({ serverTool: true })).toEqual({ kind: 'ignore' });
  });

  it('forwards other tools and non-approval answers untouched', () => {
    expect(route({ tool: 'mcp_other' })).toEqual({ kind: 'forward' });
    expect(route({ output: { result: 1 } })).toEqual({ kind: 'forward' });
  });

  it('runs an approved project tool once', () => {
    expect(route({})).toEqual({ kind: 'run' });
    expect(route({ alreadyRunning: true })).toEqual({ kind: 'ignore' });
  });

  it('answers a rejection, unless the run already started', () => {
    expect(route({ output: TOOL_EXECUTION_APPROVAL.REJECT })).toEqual({ kind: 'reply', output: REJECTED_OUTPUT });
    expect(route({ output: TOOL_EXECUTION_APPROVAL.REJECT, alreadyRunning: true })).toEqual({ kind: 'ignore' });
  });
});

describe('tool arguments and timing', () => {
  it('accepts only plain objects as arguments', () => {
    expect(asToolArguments({ path: 'a' })).toEqual({ path: 'a' });
    expect(asToolArguments(['a'])).toBeUndefined();
    expect(asToolArguments(null)).toBeUndefined();
    expect(asToolArguments('a')).toBeUndefined();
  });

  it('notes the purpose and a short command for command runs only', () => {
    expect(timingNote('workspace_run_command', { purpose: 'install', command: 'npm i' })).toBe(
      'purpose=install cmd="npm i"',
    );
    expect(timingNote('workspace_run_command', { command: 'x'.repeat(100) })).toBe(
      `purpose=other cmd="${'x'.repeat(60)}"`,
    );
    expect(timingNote('workspace_write_file', { command: 'ignored' })).toBe('');
  });
});

describe('MCP results as tool output', () => {
  it('prefers structured content, then the raw content', () => {
    expect(toolOutputFromMcp({ structuredContent: { ok: 1 }, content: [] })).toEqual({ ok: 1 });
    expect(toolOutputFromMcp({ content: [{ type: 'text', text: 'hi' }] })).toEqual({
      content: [{ type: 'text', text: 'hi' }],
    });
    expect(toolOutputFromMcp({})).toEqual({ content: [] });
  });

  it('always gives failures an error message', () => {
    expect(toolOutputFromMcp({ isError: true, structuredContent: { error: 'disk full', code: 1 } })).toEqual({
      error: 'disk full',
      code: 1,
      isError: true,
    });
    expect(
      toolOutputFromMcp({
        isError: true,
        content: [{ type: 'text', text: 'line 1' }, { type: 'image' }, { type: 'text', text: 'line 2' }],
      }),
    ).toEqual({ isError: true, error: 'line 1\nline 2' });
    expect(toolOutputFromMcp({ isError: true })).toEqual({ isError: true, error: 'Project MCP tool failed.' });
  });

  it('turns thrown values into error output', () => {
    expect(errorOutput(new Error('boom'))).toEqual({ isError: true, error: 'boom' });
    expect(errorOutput('nope')).toEqual({ isError: true, error: 'nope' });
  });
});
