/*
 * The opening model step of a build, driven through the real SDK stream with a
 * scripted model: what the model may call, whether it must call something, and
 * what reaches the browser for a tool call versus a reply that only talks.
 */
import * as aiSdk from 'ai';
import * as aiTest from 'ai/test';
import { it, vi, expect, describe } from 'vitest';
import * as agentLoop from './agent-loop';
import * as apiErrors from '~/lib/.server/api/errors';
import type { AnyMessage as ChatMessage } from '~/lib/common/messages/conversation';
import * as starter from '~/lib/common/planning/starterBuild';
import * as projectMcp from '~/lib/common/tools/projectMcp.shared';

type TaskTool = 'workspace_list_paths' | 'workspace_read_file' | 'workspace_write_file';

const REQUEST = 'Make a recipe browser';
const counts = { total: 3 };

const usage = {
  inputTokens: { ...counts, noCache: 3, cacheWrite: 0, cacheRead: 0 },
  outputTokens: { ...counts, reasoning: 0, text: 3 },
};

/** Scripted single-step replies from the stand-in model. */
const SCRIPTS = {
  browsesFiles: [
    { type: 'tool-call', toolCallId: 'peek-9', toolName: 'workspace_list_paths', input: '{"path":"src"}' },
    { type: 'finish', usage, finishReason: { unified: 'tool-calls', raw: 'tool_use' } },
  ],
  talksOnly: [
    { type: 'text-start', id: 'm1' },
    { type: 'text-delta', id: 'm1', delta: 'Great idea, I am going to build that now!' },
    { type: 'text-end', id: 'm1' },
    { type: 'finish', usage, finishReason: { unified: 'stop', raw: 'end_turn' } },
  ],
};

interface Scenario {
  script: keyof typeof SCRIPTS;
  history: ChatMessage[];
  preview: boolean;
  offered: TaskTool[];
  loopOn?: boolean;
}

async function openingStep({ script, history, preview, offered, loopOn = true }: Scenario) {
  const chunks = [{ type: 'stream-start', warnings: [] }, ...SCRIPTS[script]];
  const doStream = async () => ({ stream: aiSdk.simulateReadableStream({ chunks }) as never });
  const scripted = new aiTest.MockLanguageModelV4({ doStream });
  const loop = agentLoop.createAgentLoopTools(history, loopOn, preview, offered);
  const defs = projectMcp.projectToolDefinitions;

  const browserTools = {
    workspace_list_paths: defs.workspace_list_paths,
    workspace_read_file: defs.workspace_read_file,
    workspace_write_file: defs.workspace_write_file,
  };

  const result = await aiSdk.streamText({
    model: scripted,
    messages: [{ role: 'user', content: REQUEST }],
    tools: { ...loop.tools, ...browserTools },
    prepareStep: (opts) => loop.prepareStep(opts as never) as never,
    onError: vi.fn(),
  });

  const ui = await Array.fromAsync(
    aiSdk.toUIMessageStream({ stream: result.stream, onError: apiErrors.toSafeStreamErrorMessage }),
  );

  const firstCall = scripted.doStreamCalls[0];
  const names = (firstCall.tools ?? []).map((t) => ('name' in t ? t.name : 'unnamed')).sort();

  return { ui, choice: firstCall.toolChoice, names, errors: ui.filter((c) => c.type === 'error') };
}

const kickoff: ChatMessage[] = [{ role: 'user', content: REQUEST, metadata: { flags: [starter.STARTER_BUILD_FLAG] } }];
const everyTool: TaskTool[] = ['workspace_write_file', 'workspace_read_file', 'workspace_list_paths'];
const LOOKING = ['build_plan', 'workspace_list_paths', 'workspace_read_file'];

describe('opening step after a starter template import', () => {
  it('forces some tool call while offering only the plan and read-only tools', async () => {
    const { choice, names } = await openingStep({
      script: 'browsesFiles',
      history: kickoff,
      preview: true,
      offered: everyTool,
    });

    expect(choice).toEqual({ type: 'required' });
    expect(names).toEqual(LOOKING);
  });

  it('streams the listing call to the browser with no error chunk', async () => {
    const { ui, errors } = await openingStep({
      script: 'browsesFiles',
      history: kickoff,
      preview: true,
      offered: everyTool,
    });

    const inputs = ui.filter((c) => c.type === 'tool-input-available');

    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({ toolCallId: 'peek-9', toolName: 'workspace_list_paths', input: { path: 'src' } });
    expect(errors).toHaveLength(0);
  });

  it('reports a talk-only reply as one safe error about the missing tool call', async () => {
    const { errors } = await openingStep({ script: 'talksOnly', history: kickoff, preview: true, offered: everyTool });

    expect(errors).toHaveLength(1);
    expect((errors[0] as { errorText: string }).errorText).toMatch(/answered with text/);
  });

  it('pins the choice to build_plan when no read-only tool is on offer', async () => {
    const { choice, names } = await openingStep({
      script: 'browsesFiles',
      history: kickoff,
      preview: true,
      offered: ['workspace_write_file'],
    });

    expect(choice).toEqual({ type: 'tool', toolName: 'build_plan' });
    expect(names).toEqual(['build_plan']);
  });
});

describe('opening step of a typed message', () => {
  const question: ChatMessage[] = [{ role: 'user', content: 'Which router does this project use?' }];

  it('leaves the choice to the model and accepts a plain answer', async () => {
    const { choice, names, errors } = await openingStep({
      script: 'talksOnly',
      history: question,
      preview: false,
      offered: everyTool,
    });

    expect(choice).toEqual({ type: 'auto' });
    expect(names).toEqual(LOOKING);
    expect(errors).toEqual([]);
  });

  it('still lets the model start by looking at files', async () => {
    const { choice, ui, errors } = await openingStep({
      script: 'browsesFiles',
      history: question,
      preview: false,
      offered: everyTool,
    });

    expect(choice).toEqual({ type: 'auto' });
    expect(ui.some((c) => c.type === 'tool-input-available')).toBe(true);
    expect(errors).toEqual([]);
  });

  it('offers just the plan tool, without forcing it, when nothing read-only is available', async () => {
    const { choice, names } = await openingStep({
      script: 'talksOnly',
      history: question,
      preview: false,
      offered: ['workspace_write_file'],
    });

    expect(choice).toEqual({ type: 'auto' });
    expect(names).toEqual(['build_plan']);
  });
});

describe('opening step with the agent loop switched off', () => {
  it('imposes no tool choice or tool filter', async () => {
    const { choice, names, errors } = await openingStep({
      script: 'talksOnly',
      history: kickoff,
      preview: true,
      offered: everyTool,
      loopOn: false,
    });

    expect(choice).toEqual({ type: 'auto' });
    expect(names).toEqual(['build_finish', ...LOOKING, 'workspace_write_file'].sort());
    expect(errors).toEqual([]);
  });
});
