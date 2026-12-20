import * as aiSdk from 'ai';
import * as aiTesting from 'ai/test';
import * as fc from 'fast-check';
import { it as scenario, describe as group, expect } from 'vitest';
import * as shared from './projectMcp.shared';
import * as toolList from './projectMcp.tools';

const { projectToolDefinitions: defs, getProjectToolNames: offered, MAX_LIST_RESULTS: LIST_CAP } = shared;
const EVERY_NAME = toolList.PROJECT_TOOL_NAMES;
const HASH = '0123456789abcdef'.repeat(4);

const accepts = (name: keyof typeof defs, input: unknown) => defs[name].inputSchema.safeParse(input).success;

group('tool names on offer', () => {
  scenario('include every project tool in declaration order by default', () => {
    expect(offered()).toStrictEqual([...EVERY_NAME]);
    expect(offered(true)).toStrictEqual([...EVERY_NAME]);
  });

  scenario('lose exactly research_search and research_fetch when web search is disabled', () => {
    const withoutWeb = offered(false);

    expect(EVERY_NAME.filter((name) => !withoutWeb.includes(name))).toStrictEqual([
      'research_search',
      'research_fetch',
    ]);
    expect(withoutWeb.every((name) => name.startsWith('workspace_'))).toBe(true);
  });

  scenario('hand out a fresh array each call', () => {
    const first = offered();
    first.pop();

    expect(offered()).toHaveLength(EVERY_NAME.length);
  });
});

group('tool definitions', () => {
  scenario('cover every name with a readable description', () => {
    expect(Object.keys(defs).sort()).toStrictEqual([...EVERY_NAME].sort());

    for (const name of EVERY_NAME) {
      expect(defs[name].description).toMatch(/^[A-Z].{30,}/);
    }
  });

  scenario('advertise the numbered-edit fields as required top-level JSON properties', async () => {
    const published = await aiSdk.asSchema(defs.workspace_replace_lines.inputSchema).jsonSchema;
    const required = [...(published.required ?? [])].sort();

    expect(required).toStrictEqual(['endLine', 'expectedRevision', 'newText', 'path', 'startLine']);
    expect(Object.keys(published.properties ?? {})).not.toContain('lineRange');
  });

  scenario('reject unknown keys, misnamed keys and empty paths for a read', () => {
    expect(accepts('workspace_read_file', { path: 'lib/x.ts', numbered: true })).toBe(true);
    expect(accepts('workspace_read_file', { filePath: 'lib/x.ts' })).toBe(false);
    expect(accepts('workspace_read_file', { path: 'lib/x.ts', surplus: 'yes' })).toBe(false);
    expect(accepts('workspace_read_file', { path: '' })).toBe(false);
  });

  scenario('accept only 64-digit lowercase hex revisions (property)', () => {
    const base = { path: 'lib/x.ts', startLine: 2, endLine: 4, newText: 'z' };

    fc.assert(
      fc.property(fc.string({ maxLength: 70 }), (candidate) => {
        const valid = /^[a-f0-9]{64}$/.test(candidate);
        expect(accepts('workspace_replace_lines', { ...base, expectedRevision: candidate })).toBe(valid);
      }),
    );
    expect(accepts('workspace_replace_lines', { ...base, expectedRevision: HASH })).toBe(true);
    expect(accepts('workspace_replace_lines', { ...base, expectedRevision: HASH.toUpperCase() })).toBe(false);
  });

  scenario('require line numbers of at least one in a ranged replace', () => {
    const base = { path: 'lib/x.ts', expectedRevision: HASH, newText: '' };

    expect(accepts('workspace_replace_lines', { ...base, startLine: 0, endLine: 3 })).toBe(false);
    expect(accepts('workspace_replace_lines', { ...base, startLine: 1.5, endLine: 3 })).toBe(false);
    expect(accepts('workspace_replace_lines', { ...base, startLine: 1, endLine: 1 })).toBe(true);
  });

  scenario('make a patch pick exactly one of oldText and lineRange', () => {
    const span = { start: 2, end: 3 };

    expect(accepts('workspace_patch_file', { path: 'p', oldText: 'from', newText: 'to' })).toBe(true);
    expect(accepts('workspace_patch_file', { path: 'p', newText: 'to' })).toBe(false);
    expect(
      accepts('workspace_patch_file', {
        path: 'p',
        oldText: 'from',
        lineRange: span,
        expectedRevision: HASH,
        newText: '',
      }),
    ).toBe(false);
  });

  scenario('ask for a revision when a patch uses a line range', () => {
    const span = { start: 2, end: 3 };

    const missingRevision = defs.workspace_patch_file.inputSchema.safeParse({
      path: 'p',
      lineRange: span,
      newText: '',
    });

    expect(missingRevision.success).toBe(false);
    expect(missingRevision.error?.issues.map((issue) => issue.message).join('\n')).toMatch(/Copy the revision/);
    expect(accepts('workspace_patch_file', { path: 'p', lineRange: span, newText: '', expectedRevision: HASH })).toBe(
      true,
    );
  });

  scenario('bound list, search, related-file and web-search limits', () => {
    expect(accepts('workspace_list_paths', {})).toBe(true);
    expect(accepts('workspace_list_paths', { limit: LIST_CAP })).toBe(true);
    expect(accepts('workspace_list_paths', { limit: LIST_CAP + 1 })).toBe(false);
    expect(accepts('workspace_search_content', { query: 'q', limit: 200 })).toBe(true);
    expect(accepts('workspace_search_content', { query: 'q', limit: 201 })).toBe(false);
    expect(accepts('workspace_find_related_files', { path: 'a.ts', limit: 101 })).toBe(false);
    expect(accepts('research_search', { query: 'q', limit: 11 })).toBe(false);
  });

  scenario('bound command length and allow only the known purposes', () => {
    expect(accepts('workspace_run_command', { command: 'y'.repeat(4000) })).toBe(true);
    expect(accepts('workspace_run_command', { command: 'y'.repeat(4001) })).toBe(false);

    for (const purpose of ['run', 'test', 'install', 'other']) {
      expect(accepts('workspace_run_command', { command: 'pnpm vitest', purpose })).toBe(true);
    }

    expect(accepts('workspace_run_command', { command: 'pnpm vitest', purpose: 'publish' })).toBe(false);
  });

  scenario('trim and cap the optional replacement reason of a write', () => {
    const parsed = defs.workspace_write_file.inputSchema.safeParse({
      path: 'w.ts',
      content: '',
      replacementReason: '  full rewrite  ',
    });

    expect(parsed.success && parsed.data.replacementReason).toBe('full rewrite');
    expect(accepts('workspace_write_file', { path: 'w.ts', content: '', replacementReason: 'r'.repeat(501) })).toBe(
      false,
    );
  });
});

group('input errors inside a model stream', () => {
  const TOOL_CALL = 'tool-call' as const;
  const FINISH = 'finish' as const;

  const usage = {
    inputTokens: { total: 2, noCache: 2, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 2, text: 2, reasoning: 0 },
  };

  /** A model that first calls the read tool with a wrong key, then with the right one once it saw a tool result. */
  function selfCorrectingModel() {
    return new aiTesting.MockLanguageModelV4({
      doStream: async (options) => {
        const sawResult = options.prompt.some((entry) => entry.role === 'tool');
        const toolName: keyof typeof defs = 'workspace_read_file';

        const call = {
          toolCallId: sawResult ? 'second-try' : 'first-try',
          input: JSON.stringify(sawResult ? { path: 'lib/entry.ts' } : { target: 'lib/entry.ts' }),
          toolName,
          type: TOOL_CALL,
        };

        const done = { usage, finishReason: { unified: 'tool-calls' as const, raw: 'tool_use' }, type: FINISH };

        return { stream: aiSdk.simulateReadableStream({ chunks: [call, done] }) };
      },
    });
  }

  scenario('are reported back so the model can fix the call in the next step', async () => {
    const model = selfCorrectingModel();

    const streamed = await aiSdk.streamText({
      model,
      prompt: 'Open lib/entry.ts please.',
      tools: { workspace_read_file: defs.workspace_read_file },
      stopWhen: aiSdk.isStepCount(2),
    });

    const parts = await Array.fromAsync(aiSdk.toUIMessageStream({ stream: streamed.stream }));
    const available = parts.filter((part) => part.type === 'tool-input-available');
    const rejected = parts.filter((part) => part.type === 'tool-input-error');

    expect(model.doStreamCalls.length).toBe(2);
    expect(available).toStrictEqual([
      expect.objectContaining({ toolCallId: 'second-try', input: { path: 'lib/entry.ts' } }),
    ]);
    expect(rejected).toStrictEqual([
      expect.objectContaining({ toolCallId: 'first-try', errorText: expect.stringMatching(/path/) }),
    ]);
  });
});

scenario('rejects blank or null-containing inputs while preserving meaningful spaces', () => {
  for (const text of ['  ', '\t', 'bad\0input']) {
    expect(accepts('workspace_run_command', { command: text })).toBe(false);
    expect(accepts('workspace_read_file', { path: text })).toBe(false);
    expect(accepts('workspace_stop_process', { processId: text })).toBe(false);
  }
  expect(defs.workspace_read_file.inputSchema.parse({ path: ' a b ' }).path).toBe(' a b ');
});

scenario('rejects inverted edit ranges before dispatch for both range formats', () => {
  const edit = { path: 'src/a.ts', expectedRevision: HASH, newText: 'updated' };
  expect(accepts('workspace_replace_lines', { ...edit, startLine: 9, endLine: 3 })).toBe(false);
  expect(accepts('workspace_patch_file', { ...edit, lineRange: { start: 9, end: 3 } })).toBe(false);
});

scenario('assigns every published tool a policy and withholds unknown operations before edits', () => {
  expect(Object.keys(defs).sort()).toEqual([...EVERY_NAME].sort());

  for (const name of ['workspace_unlisted', 'constructor', '__proto__', 'project_write_file']) {
    expect(toolList.policyFor(name)).toBeUndefined();
    expect(toolList.availableBeforeEdit(name, true)).toBe(false);
  }
  expect(toolList.availableBeforeEdit('workspace_delete_path', true)).toBe(false);
  expect(toolList.availableBeforeEdit('workspace_write_file', false)).toBe(false);
  expect(toolList.availableBeforeEdit('workspace_write_file', true)).toBe(true);
});
