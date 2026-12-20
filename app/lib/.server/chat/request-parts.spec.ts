import type { UIMessage } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { hasImportedTemplate, shownPaths } from './context-step';
import { continuationMessages } from './continuation';
import { composeGuidance } from './guidance';
import { progressReporter } from './progress';
import { AGENT_STEP_CEILING, requestTimeout, retryNotice, stepLimit } from './run-limits';
import { builtInToolCallAnnotation, combineTools, disabledToolNames, webToolNames } from './tool-set';
import { createUsageTally } from './usage-tally';
import { getMessageText } from '~/lib/common/messages/conversation';
import { CONTINUE_PROMPT } from '~/lib/common/prompts/build-prompt';

const say = (role: 'user' | 'assistant', text: string, id = `${role}-${text.length}`): UIMessage => ({
  id,
  role,
  parts: [{ type: 'text', text }],
});

describe('composeGuidance', () => {
  it('joins the pieces in a fixed order and skips missing ones', () => {
    expect(composeGuidance({ voice: 'VOICE', library: 'LIB', memory: 'MEM' })).toBe('LIB\n\nMEM\n\nVOICE');
    expect(composeGuidance({ brief: 'BRIEF', library: '' })).toBe('BRIEF');
    expect(composeGuidance({})).toBeUndefined();
    expect(composeGuidance({ brief: 'BRIEF', skillsHub: 'HUB', library: 'LIB' })).toBe('LIB\n\nHUB\n\nBRIEF');
  });
});

describe('createUsageTally', () => {
  it('adds side and main calls, counting cache tokens for the main call only', () => {
    const tally = createUsageTally();
    const cached = { inputTokenDetails: { cacheReadTokens: 30, cacheWriteTokens: 5, noCacheTokens: 5 } };

    tally.add({ inputTokens: 10, outputTokens: 2, totalTokens: 12, ...cached } as never);
    tally.add(undefined);
    tally.add({ inputTokens: 40, outputTokens: 8, totalTokens: 48, ...cached } as never, { withCache: true });

    expect(tally.totals()).toEqual({
      promptTokens: 50,
      completionTokens: 10,
      totalTokens: 60,
      cacheReadTokens: 30,
      cacheWriteTokens: 5,
    });
  });
});

describe('tool set', () => {
  const project = { workspace_read_file: { description: 'Read a file' }, research_search: { description: 'Search' } };
  const agent = { build_plan: { description: 'Plan' } };

  it('lists the tools switched off', () => {
    expect(disabledToolNames({ a: true, b: false, c: false })).toEqual(['b', 'c']);
    expect(disabledToolNames(undefined)).toEqual([]);
  });

  it('combines the groups', () => {
    const tools = combineTools({
      connector: { github_search: {} } as never,
      project: project as never,
      agent: agent as never,
    });

    expect(Object.keys(tools)).toEqual(['github_search', 'workspace_read_file', 'research_search', 'build_plan']);
    expect(webToolNames(project as never)).toEqual(['research_search']);
  });

  it('refuses a built-in name taken by a connector or by another built-in', () => {
    expect(() =>
      combineTools({ connector: { research_search: {} } as never, project: project as never, agent: {} }),
    ).toThrow('Two tools share a name: research_search');
    expect(() =>
      combineTools({ connector: {}, project: project as never, agent: { workspace_read_file: {} } as never }),
    ).toThrow('Two tools share a name: workspace_read_file');
    expect(() =>
      combineTools({
        connector: { use_skill: {} } as never,
        project: {},
        agent: {},
        skill: { use_skill: {} } as never,
      }),
    ).toThrow(/use_skill/);
  });

  it('annotates built-in tool calls by where they run', () => {
    const groups = { project: project as never, agent: agent as never };

    expect(builtInToolCallAnnotation({ toolCallId: '1', toolName: 'workspace_read_file' }, groups)).toEqual({
      type: 'toolCall',
      toolCallId: '1',
      serverName: 'Project MCP',
      toolName: 'workspace_read_file',
      toolDescription: 'Read a file',
    });
    expect(builtInToolCallAnnotation({ toolCallId: '2', toolName: 'research_search' }, groups)?.serverName).toBe(
      'Web MCP',
    );
    expect(builtInToolCallAnnotation({ toolCallId: '3', toolName: 'build_plan' }, groups)?.serverName).toBe('Agent');
    expect(builtInToolCallAnnotation({ toolCallId: '4', toolName: 'github_search' }, groups)).toBeNull();
    expect(
      builtInToolCallAnnotation(
        { toolCallId: '5', toolName: 'use_skill' },
        { ...groups, skill: { use_skill: {} } as never },
      )?.serverName,
    ).toBe('Team skills');
  });
});

describe('run limits', () => {
  it('takes one step by default and caps the agent loop', () => {
    expect(stepLimit(false, undefined)).toBe(1);
    expect(stepLimit(false, 30)).toBe(30);
    expect(stepLimit(true, undefined)).toBe(AGENT_STEP_CEILING);
    expect(stepLimit(true, 4)).toBe(4);
    expect(stepLimit(true, 100)).toBe(AGENT_STEP_CEILING);
  });

  it('gives a recovering agent per-step limits and others a chunk limit', () => {
    expect(requestTimeout(true)).toEqual({ stepMs: 660_000, totalMs: 900_000 });
    expect(requestTimeout(false)).toEqual({ chunkMs: 45_000 });
  });

  it('explains each kind of retry', () => {
    expect(retryNotice('tool-call')).toMatch(/skipped an action/);
    expect(retryNotice('provider')).toMatch(/went quiet/);
  });
});

describe('continuationMessages', () => {
  it('records the partial reply and asks the same model to continue', () => {
    const history = [
      say('user', '[Model: claude-opus-5-5]\n\n[Provider: Anthropic]\n\nBuild it'),
      say('assistant', 'ok'),
    ];

    const [reply, ask] = continuationMessages(history, 'Half of the');

    expect(reply.role).toBe('assistant');
    expect(getMessageText(reply)).toBe('Half of the');
    expect(ask.role).toBe('user');
    expect(getMessageText(ask)).toBe(`[Model: claude-opus-5-5]\n\n[Provider: Anthropic]\n\n${CONTINUE_PROMPT}`);
    expect(reply.id).not.toBe(ask.id);
  });
});

describe('context step helpers', () => {
  it('recognizes a chat that imported template files', () => {
    const imported = say('assistant', '<devrArtifact title="Files" id="imported-files">…</devrArtifact>');

    expect(hasImportedTemplate([say('user', 'hi'), imported])).toBe(true);
    expect(hasImportedTemplate([say('user', '<devrArtifact id="imported-files">')])).toBe(false);
    expect(hasImportedTemplate([say('assistant', '<devrArtifact id="code-content">')])).toBe(false);
  });

  it('shows paths without the work directory', () => {
    expect(shownPaths({ '/home/project/src/App.tsx': undefined, 'other/x.ts': undefined })).toEqual([
      '/src/App.tsx',
      'other/x.ts',
    ]);
  });
});

describe('progressReporter', () => {
  it('numbers the progress lines from one', () => {
    const write = vi.fn();
    const progress = progressReporter({ write });

    progress('route', 'complete', 'Routed');
    progress('response', 'in-progress', 'Generating Response');

    expect(write.mock.calls.map(([chunk]) => chunk.data.order)).toEqual([1, 2]);
    expect(write.mock.calls[1][0]).toEqual({
      type: 'data-progress',
      data: { type: 'progress', label: 'response', status: 'in-progress', order: 2, message: 'Generating Response' },
    });
  });
});
