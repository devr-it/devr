import * as aiSdk from 'ai';
import * as aiTest from 'ai/test';
import * as fc from 'fast-check';
import { it, expect, describe } from 'vitest';
import * as toolInput from './project-tool-input';
import * as apiErrors from '~/lib/.server/api/errors';
import * as projectMcp from '~/lib/runtime/projectMcp.shared';

const HASH = 'e1'.repeat(32);

/** A numbered patch that already passes the schema; repairs should end up here. */
const validPatch = { path: 'web/index.ts', expectedRevision: HASH, lineRange: { start: 4, end: 9 }, newText: 'x()' };

const planBase = { goal: 'A habit tracker', steps: ['Lay out pages', 'Store habits'], requiresPreview: false };

const validLines = { path: 'web/index.ts', startLine: 2, endLine: 5, expectedRevision: HASH, newText: 'y();' };

type RepairInput = Parameters<typeof toolInput.repairBuildToolCall>[0];

const inputError = (toolName: string) =>
  new aiSdk.InvalidToolInputError({ toolName, toolInput: '?', cause: new Error('rejected by schema') });

function attemptRepair(toolName: string, args: unknown, error: unknown = inputError(toolName)) {
  const input = typeof args === 'string' ? args : JSON.stringify(args);
  const toolCall = { type: 'tool-call', toolCallId: 'tc-42', toolName, input };

  return toolInput.repairBuildToolCall({ toolCall, error } as unknown as RepairInput);
}

async function repairedArgs(toolName: string, args: unknown) {
  const fixed = await attemptRepair(toolName, args);
  return fixed === null ? null : JSON.parse(fixed.input);
}

const asJson = (value: unknown) => JSON.stringify(value);

describe('coerceLineRange', () => {
  it.each<[string, unknown, Record<string, number>]>([
    ['JSON object text', '{"start":5,"end":12}', { start: 5, end: 12 }],
    ['JSON array text', '[8, 10]', { start: 8, end: 10 }],
    ['an unquoted literal', '{start: 2, end: 20}', { start: 2, end: 20 }],
    ['a reversed, padded unquoted literal', '  {end: 30 , start :25}', { end: 30, start: 25 }],
    ['a two-item array', [14, 16], { start: 14, end: 16 }],
  ])('converts %s', (_kind, given, wanted) => {
    expect(toolInput.coerceLineRange(given)).toEqual(wanted);
  });

  it.each<[string, unknown]>([
    ['a well-formed range object', { start: 3, end: 4 }],
    ['a three-item array', [4, 5, 6]],
    ['a one-item array', [9]],
    ['an unquoted literal with a duplicated key', '{end: 3, end: 4}'],
    ['free text', 'from line 2 to 6'],
    ['an unquoted literal with a minus sign', '{start: 1, end: -4}'],
    ['undefined', undefined],
    ['null', null],
    ['a bare number', 17],
    ['a boolean', true],
  ])('hands back %s unchanged', (_kind, given) => {
    expect(toolInput.coerceLineRange(given)).toBe(given);
  });

  it('turns every integer pair, raw or as JSON text, into start and end', () => {
    fc.assert(
      fc.property(fc.integer(), fc.integer(), (a, b) => {
        expect(toolInput.coerceLineRange([a, b])).toEqual({ start: a, end: b });
        expect(toolInput.coerceLineRange(asJson([a, b]))).toEqual({ start: a, end: b });
      }),
    );
  });

  it('reads unquoted literals of natural numbers in both key orders', () => {
    fc.assert(
      fc.property(fc.nat(), fc.nat(), fc.boolean(), (a, b, flip) => {
        const literal = flip ? `{ end:${b}, start:${a} }` : `{start: ${a}, end: ${b}}`;
        expect(toolInput.coerceLineRange(literal)).toEqual({ start: a, end: b });
      }),
    );
  });
});

describe('repairBuildToolCall guards', () => {
  it('returns null for an error that is not about tool input', async () => {
    expect(await attemptRepair('project_patch_file', { ...validPatch, lineRange: [4, 9] }, new TypeError('x'))).toBe(
      null,
    );
  });

  it('returns null for tools without a repair', async () => {
    expect(await attemptRepair('project_write_file', { path: 'f', content: false })).toBe(null);
    expect(await attemptRepair('project_replace_lines', { ...validLines, startLine: '2' })).toBe(null);
  });

  it.each([['{oops'], ['[3,4]'], ['null'], ['"just text"'], ['12']])(
    'returns null when the input %s is not a JSON object',
    async (raw) => {
      expect(await attemptRepair('project_patch_file', raw)).toBe(null);
      expect(await attemptRepair('agent_plan', raw)).toBe(null);
    },
  );
});

describe('repairBuildToolCall for project_patch_file', () => {
  it.each<[string, unknown]>([
    ['unquoted text', '{start: 4, end: 9}'],
    ['JSON text', '{"start":4,"end":9}'],
    ['an array pair', [4, 9]],
    ['array text', '[4,9]'],
  ])('normalises a lineRange given as %s and keeps the other fields', async (_kind, lineRange) => {
    expect(await repairedArgs('project_patch_file', { ...validPatch, lineRange })).toEqual(validPatch);
  });

  it('strips a replacementReason borrowed from the write tool', async () => {
    expect(await repairedArgs('project_patch_file', { ...validPatch, replacementReason: 'cleanup' })).toEqual(
      validPatch,
    );
  });

  it('normalises the range and strips the stray reason in one go', async () => {
    const args = { ...validPatch, replacementReason: 'cleanup', lineRange: '[4, 9]' };
    expect(await repairedArgs('project_patch_file', args)).toEqual(validPatch);
  });

  it('preserves the call id, tool name and call type', async () => {
    const fixed = await attemptRepair('project_patch_file', { ...validPatch, lineRange: [4, 9] });
    expect(fixed).toMatchObject({ type: 'tool-call', toolCallId: 'tc-42', toolName: 'project_patch_file' });
  });

  it('refuses when the stray reason is not a string', async () => {
    expect(await attemptRepair('project_patch_file', { ...validPatch, replacementReason: { why: 1 } })).toBe(null);
  });

  it('refuses when there is neither a range to normalise nor a reason to strip', async () => {
    expect(await attemptRepair('project_patch_file', { ...validPatch, expectedRevision: 'abc' })).toBe(null);
  });

  it.each<[string, unknown]>([
    ['three numbers', [4, 9, 12]],
    ['a zero start', [0, 9]],
    ['a duplicated key', '{end: 4, end: 9}'],
  ])('refuses a range made of %s', async (_kind, lineRange) => {
    expect(await attemptRepair('project_patch_file', { ...validPatch, replacementReason: 'r', lineRange })).toBe(null);
  });

  it('refuses when other fields are still wrong after normalising', async () => {
    expect(await attemptRepair('project_patch_file', { ...validPatch, lineRange: [4, 9], path: '' })).toBe(null);
  });
});

describe('repairBuildToolCall for agent_plan', () => {
  it('numbers plain-sentence criteria and keeps the rest of the plan', async () => {
    const plan = await repairedArgs('agent_plan', { ...planBase, criteria: ['Habits persist', 'Streaks show'] });

    expect(plan).toEqual({
      ...planBase,
      criteria: [
        { id: 'criterion-1', description: 'Habits persist' },
        { id: 'criterion-2', description: 'Streaks show' },
      ],
    });
  });

  it.each<[string, unknown]>([
    ['an empty-looking sentence', ['Habits persist', '\t']],
    ['a mix of strings and objects', ['Habits persist', { id: 'c', description: 'd' }]],
    ['a single string instead of a list', 'Habits persist'],
    ['an empty string entry', ['']],
  ])('leaves criteria with %s alone', async (_kind, criteria) => {
    expect(await attemptRepair('agent_plan', { ...planBase, criteria })).toBe(null);
  });

  it('leaves a plan alone when it would still fail validation', async () => {
    expect(await attemptRepair('agent_plan', { ...planBase, steps: [], criteria: ['ok'] })).toBe(null);
  });

  it('assigns criterion ids 1..n for any n sentences', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.stringMatching(/^[A-Z][a-z ]{0,20}$/), { minLength: 1, maxLength: 8 }),
        async (texts) => {
          const plan = await repairedArgs('agent_plan', { ...planBase, criteria: texts });
          expect(plan.criteria.map((c: { id: string }) => c.id)).toEqual(texts.map((_t, n) => `criterion-${n + 1}`));
        },
      ),
      { numRuns: 25 },
    );
  });
});

describe('getProjectPatchInputHint', () => {
  const hintFor = (value: unknown) =>
    toolInput.getProjectPatchInputHint(typeof value === 'string' ? value : asJson(value));

  const NOT_OBJECT = 'Send one valid JSON object with the patch arguments.';
  const RANGE_HINT = 'Use lineRange as an object with positive integer start and end fields.';
  const REV_HINT = 'Copy expectedRevision from the latest numbered read.';

  it.each([[''], ['nope'], ['[]'], ['7']])('asks for an object when given %j', (raw) => {
    expect(hintFor(raw)).toBe(NOT_OBJECT);
  });

  it('accepts an empty object as an object and names the missing fields', () => {
    const hint = hintFor('{}');

    expect(hint).toContain('Supply the file path as a non-empty string.');
    expect(hint).toContain('Supply newText as a string with the replacement code.');
  });

  it('points at the schema for input that is actually valid', () => {
    expect(hintFor(validPatch)).toBe('Use the declared patch input schema.');
  });

  it('describes the expected range shape', () => {
    expect(hintFor({ ...validPatch, lineRange: '4-9' })).toContain(RANGE_HINT);
  });

  it('asks for the revision when it is malformed or missing', () => {
    const { expectedRevision: _gone, ...withoutRevision } = validPatch;

    expect(hintFor({ ...validPatch, expectedRevision: 'XYZ' })).toBe(REV_HINT);
    expect(hintFor(withoutRevision)).toBe(REV_HINT);
  });

  it('flags an empty oldText and an unwanted expectedContent', () => {
    expect(hintFor({ path: 'f', oldText: '', newText: 'n' })).toContain('Supply a non-empty oldText string');
    expect(hintFor({ ...validPatch, expectedContent: false })).toContain('Omit expectedContent when patching');
  });

  it('requires exactly one of lineRange and oldText', () => {
    expect(hintFor({ ...validPatch, oldText: 'abc' })).toMatch(/^Supply exactly one of lineRange or oldText\./);
    expect(hintFor({ path: 'f', newText: 'n' })).toMatch(/^Supply exactly one of lineRange or oldText\./);
  });

  it('redirects a single stray replacementReason to the write tool', () => {
    expect(hintFor({ ...validPatch, replacementReason: 'because' })).toBe(
      'Remove replacementReason. It belongs to project_write_file.',
    );
  });

  it('uses a generic removal message for other unknown keys, naming none of them', () => {
    const extraTop = hintFor({ ...validPatch, replacementReason: 'because', sessionKey: 'sess-123' });
    const extraNested = hintFor({ ...validPatch, lineRange: { start: 4, end: 9, by: 2 } });

    expect([extraTop, extraNested]).toEqual([
      'Remove fields outside the patch schema.',
      'Remove fields outside the patch schema.',
    ]);
  });
});

describe('getProjectWriteInputHint', () => {
  const NEEDS_OBJECT =
    'Send one complete JSON object with path and content. If a long source response was cut off, split the implementation into smaller complete files.';

  it.each([['{}'], ['{"path": "src/x.ts", "content": "trunc'], ['null'], ['[1]'], ['false']])(
    'asks for a complete object when given %j',
    (raw) => {
      expect(toolInput.getProjectWriteInputHint(raw)).toBe(NEEDS_OBJECT);
    },
  );

  it('points at the schema for valid input', () => {
    expect(toolInput.getProjectWriteInputHint(asJson({ path: 'b.md', content: '# b', overwrite: true }))).toBe(
      'Use the declared file write input schema.',
    );
  });

  it('names each faulty field exactly once and never echoes unknown data', () => {
    const hint = toolInput.getProjectWriteInputHint(
      asJson({ path: 4, content: null, overwrite: 1, replacementReason: 'w'.repeat(600), dbPassword: 'pw-777' }),
    );

    const sentences = hint.split(/(?<=\.) /);

    expect(sentences.length).toBe(new Set(sentences).size);

    for (const expected of [
      'Supply the file path as a non-empty string.',
      'Supply the complete file contents as a string with real line breaks.',
      'Supply overwrite as a boolean or omit it.',
      'Omit replacementReason or supply a string of at most 500 characters.',
      'Remove fields outside the file write schema.',
    ]) {
      expect(hint).toContain(expected);
    }

    expect(hint).not.toMatch(/dbPassword|pw-777/);
  });
});

describe('getProjectReplaceLinesInputHint', () => {
  it('asks for every field when the object is empty or absent', () => {
    for (const raw of ['{}', 'garbage']) {
      expect(toolInput.getProjectReplaceLinesInputHint(raw)).toBe(
        'Send one complete JSON object with path, startLine, endLine, expectedRevision, and newText. For a full-file replacement, use project_write_file with complete source.',
      );
    }
  });

  it('points at the schema for valid input', () => {
    expect(toolInput.getProjectReplaceLinesInputHint(asJson(validLines))).toBe(
      'Use the declared numbered edit input schema.',
    );
  });

  it('gives the line-number advice once when both line fields are wrong', () => {
    expect(toolInput.getProjectReplaceLinesInputHint(asJson({ ...validLines, startLine: -1, endLine: 2.5 }))).toBe(
      'Supply startLine and endLine as positive JSON integers from the numbered read.',
    );
  });

  it('covers a bad revision, non-string text and unexpected fields', () => {
    const hint = toolInput.getProjectReplaceLinesInputHint(
      asJson({ ...validLines, expectedRevision: 'short', newText: [], unexpected: 'z' }),
    );

    expect(hint).toContain('Copy the entire revision from the latest numbered read into expectedRevision.');
    expect(hint).toContain('Supply newText as a string with the complete replacement lines.');
    expect(hint).toContain('Remove fields outside the numbered edit schema.');
    expect(hint).not.toContain('unexpected');
  });
});

describe('hint privacy', () => {
  it('never repeats a planted key or value in any hint', () => {
    const planted = fc.stringMatching(/^QX[A-Z0-9]{7}$/);

    const hinters = [
      toolInput.getProjectPatchInputHint,
      toolInput.getProjectWriteInputHint,
      toolInput.getProjectReplaceLinesInputHint,
    ];

    fc.assert(
      fc.property(
        planted,
        planted,
        fc.nat({ max: 2 }),
        fc.dictionary(fc.string(), fc.jsonValue()),
        (key, val, which, junk) => {
          const hint = hinters[which](asJson({ ...junk, path: val, content: val, newText: val, [key]: val }));

          expect(hint.includes(key)).toBe(false);
          expect(hint.includes(val)).toBe(false);
        },
      ),
    );
  });
});

describe('repair wired into an SDK stream', () => {
  const one = { total: 1 };

  const tokens = {
    inputTokens: { ...one, noCache: 1, cacheWrite: 0, cacheRead: 0 },
    outputTokens: { ...one, reasoning: 0, text: 1 },
  };

  type UiChunk = { type: string; errorText?: string };

  /** Runs one project_patch_file call through streamText and collects the UI chunks. */
  async function runPatchCall(args: Record<string, unknown>): Promise<UiChunk[]> {
    const chunks = [
      { type: 'tool-call' as const, toolCallId: 'patch-7', toolName: 'project_patch_file', input: asJson(args) },
      { type: 'finish' as const, usage: tokens, finishReason: { unified: 'tool-calls' as const, raw: 'tool_use' } },
    ];

    const doStream = async () => ({ stream: aiSdk.simulateReadableStream({ chunks }) });
    const mockModel = new aiTest.MockLanguageModelV4({ doStream });
    const patchOnly = { project_patch_file: projectMcp.projectToolDefinitions.project_patch_file };
    const fixCall = toolInput.repairBuildToolCall;
    const mustCallTool = 'required' as const;

    const run = await aiSdk.streamText({
      model: mockModel,
      tools: patchOnly,
      prompt: 'Patch it.',
      repairToolCall: fixCall,
      toolChoice: mustCallTool,
    });
    const collected = await Array.fromAsync(
      aiSdk.toUIMessageStream({ stream: run.stream, onError: apiErrors.toSafeStreamErrorMessage }),
    );

    expect(mockModel.doStreamCalls).toHaveLength(1);

    return collected as UiChunk[];
  }

  const ofType = (chunks: UiChunk[], type: string) => chunks.filter((chunk) => chunk.type === type);

  it.each<[string, Record<string, unknown>]>([
    ['an unquoted range', { lineRange: '{start: 4, end: 9}' }],
    ['an array range plus a stray reason', { lineRange: [4, 9], replacementReason: 'tidy' }],
    ['only a stray reason', { replacementReason: 'tidy' }],
  ])('emits the repaired input for %s without executing it', async (_kind, overrides) => {
    const chunks = await runPatchCall({ ...validPatch, ...overrides });

    expect(chunks.filter((c) => c.type.startsWith('tool-input'))).toEqual([
      expect.objectContaining({ type: 'tool-input-available', toolCallId: 'patch-7', input: validPatch }),
    ]);
    expect(ofType(chunks, 'tool-output-available')).toHaveLength(0);
  });

  it.each<[Record<string, unknown>, string]>([
    [{ lineRange: [4, 9, 10] }, 'positive integer start and end'],
    [{ lineRange: [0, 9] }, 'positive integer start and end'],
    [{ lineRange: '{end: 4, end: 9}' }, 'positive integer start and end'],
    [{ lineRange: [4, 9], expectedRevision: 'nothex' }, 'Copy expectedRevision'],
    [{ leakyField: 'classified-data' }, 'Remove fields outside the patch schema'],
  ])('surfaces a fixed-wording hint for %o', async (overrides, expected) => {
    const chunks = await runPatchCall({ ...validPatch, ...overrides, replacementReason: 'classified-data' });
    const [failure] = ofType(chunks, 'tool-input-error');

    expect(ofType(chunks, 'tool-input-available')).toHaveLength(0);
    expect(failure?.errorText).toContain(expected);
    expect(failure?.errorText).not.toMatch(/classified-data|leakyField/);
  });
});
