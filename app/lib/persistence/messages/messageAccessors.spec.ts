/*
 * The readers must give the same answer whichever layout a message was saved
 * in. Most cases below build one record per layout (v4: content strings and
 * arrays, wrapped tool calls, string annotations, raw base64; current: parts,
 * flat tool parts, metadata.flags, data-* parts, data URLs) and compare.
 */
import * as fc from 'fast-check';
import { it, expect, describe } from 'vitest';
import * as mm from '~/lib/common/messages/conversation';

const RAW = 'AAECAwQFBgcICQ==';
const asDataUrl = (mime: string, body = RAW) => `data:${mime};base64,${body}`;

const words = (text: string) => ({ type: 'text', text });
const DONE: mm.ToolState = 'output-available';

describe('getMessageText across layouts', () => {
  it('joins current-layout text parts in order', () => {
    expect(mm.getMessageText({ parts: [words('left '), words('right')] })).toBe('left right');
  });

  it('returns a v4 string body unchanged', () => {
    expect(mm.getMessageText({ content: 'left right' })).toBe('left right');
  });

  it('reads a v4 body stored as a list of parts', () => {
    expect(mm.getMessageText({ content: [words('left '), words('right')] })).toBe('left right');
  });

  it('chooses parts when a record carries both layouts', () => {
    expect(mm.getMessageText({ parts: [words('fresh')], content: 'superseded' })).toBe('fresh');
  });

  it('uses content when parts is an empty list', () => {
    expect(mm.getMessageText({ parts: [], content: 'kept from v4' })).toBe('kept from v4');
  });

  it('skips reasoning, files and tool calls', () => {
    const parts = [
      { type: 'reasoning', text: 'internal monologue' },
      words('visible'),
      { type: 'file', mediaType: 'image/webp', url: asDataUrl('image/webp') },
      { type: 'tool-grep', toolCallId: 'g', state: 'input-available' },
    ];

    expect(mm.getMessageText({ parts })).toBe('visible');
  });

  it.each([
    ['an empty record', {}],
    ['content left undefined', { content: undefined }],
    ['content set to null', { content: null }],
    ['a numeric body', { content: 314 }],
    ['an empty parts list', { parts: [] }],
    ['a boolean body', { content: true }],
  ])('is empty for %s', (_case, record) => {
    expect(mm.getMessageText(record)).toBe('');
  });

  it('agrees for every chunking of the same words', () => {
    fc.assert(
      fc.property(fc.array(fc.string(), { minLength: 1, maxLength: 6 }), (chunks) => {
        const whole = chunks.join('');
        const asParts = chunks.map(words);

        expect([
          mm.getMessageText({ parts: asParts }),
          mm.getMessageText({ content: asParts }),
          mm.getMessageText({ content: whole }),
        ]).toEqual([whole, whole, whole]);
      }),
    );
  });
});

describe('tool part readers', () => {
  const sharedInput = { glob: 'lib/**/*.ts' };
  const sharedOutput = { matches: 12 };

  const v4Wrapped = {
    type: `tool-${'invocation'}`,
    toolInvocation: {
      toolCallId: 'tc-41',
      toolName: 'globFiles',
      args: sharedInput,
      state: 'result',
      result: sharedOutput,
    },
  };

  const flat = { type: 'tool-globFiles', toolCallId: 'tc-41', input: sharedInput, output: sharedOutput, state: DONE };

  const viaConnector = {
    type: `dynamic-${'tool'}`,
    toolName: 'globFiles',
    toolCallId: 'tc-41',
    input: sharedInput,
    output: sharedOutput,
    state: DONE,
  };

  it.each([
    ['v4 wrapped', v4Wrapped],
    ['flat', flat],
    ['connector', viaConnector],
  ])('reads a %s call the same way', (_layout, part) => {
    expect({
      tool: mm.isToolPart(part),
      name: mm.getToolName(part),
      id: mm.getToolCallId(part),
      input: mm.getToolInput(part),
      output: mm.getToolOutput(part),
      state: mm.getToolState(part),
      finished: mm.isToolResultPart(part),
      pending: mm.isToolCallPart(part),
    }).toEqual({
      tool: true,
      name: 'globFiles',
      id: 'tc-41',
      input: sharedInput,
      output: sharedOutput,
      state: DONE,
      finished: true,
      pending: false,
    });
  });

  it.each([undefined, null, 'tool-grep', 42, words('plain'), { type: 'file' }, {}, { type: 7 }])(
    'does not count %j as a tool part',
    (value) => {
      expect(mm.isToolPart(value)).toBe(false);
    },
  );

  it.each([undefined, null, words('plain')])('reads nothing tool-related from %j', (value) => {
    const read = [mm.getToolName, mm.getToolCallId, mm.getToolInput, mm.getToolOutput, mm.getToolState].map((fn) =>
      fn(value),
    );

    expect(read).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it('takes the tool name from any tool-<name> type', () => {
    const toolName = fc.stringMatching(/^[a-z][A-Za-z0-9_]{0,12}$/).filter((name) => name !== 'invocation');

    fc.assert(fc.property(toolName, (name) => mm.getToolName({ type: `tool-${name}` }) === name));
  });

  const v4Stages = ['partial-call', 'call', 'result'];
  const sameStates = ['input-streaming', 'input-available', DONE];

  it.each(v4Stages.map((stage, at) => [stage, sameStates[at]]))(
    'translates the v4 stage %s into %s',
    (stage, expected) => {
      expect(mm.getToolState({ toolInvocation: { state: stage } })).toBe(expected);
    },
  );

  it.each([
    'input-streaming',
    'input-available',
    DONE,
    'output-error',
    'output-denied',
    ...['requested', 'responded'].map((step) => `approval-${step}`),
  ])('leaves the current state %s as it is', (state) => {
    expect(mm.getToolState({ type: 'tool-zip', state })).toBe(state);
  });

  it('counts in-flight calls as pending in both layouts', () => {
    const inFlight = [
      { toolInvocation: { state: 'partial-call' } },
      { toolInvocation: { state: 'call' } },
      { type: 'tool-zip', state: 'input-streaming' },
      { type: 'tool-zip', state: 'input-available' },
    ];

    expect(inFlight.map((part) => [mm.isToolCallPart(part), mm.isToolResultPart(part)])).toEqual(
      inFlight.map(() => [true, false]),
    );
  });

  it('counts success, error and denial as results', () => {
    const ended = [
      { toolInvocation: { state: 'result' } },
      { type: 'tool-zip', state: DONE },
      { type: 'tool-zip', state: 'output-error' },
      { type: 'tool-zip', state: 'output-denied' },
    ];

    expect(ended.map((part) => [mm.isToolResultPart(part), mm.isToolCallPart(part)])).toEqual(
      ended.map(() => [true, false]),
    );
  });

  it('counts a call waiting for approval as neither pending nor finished', () => {
    const waiting = { type: 'tool-zip', state: 'approval-requested' };

    expect([mm.isToolCallPart(waiting), mm.isToolResultPart(waiting)]).toEqual([false, false]);
  });
});

describe('file part readers', () => {
  const v4File = { type: 'file', mimeType: 'image/webp', data: RAW };
  const flatFile = { type: 'file', mediaType: 'image/webp', url: asDataUrl('image/webp') };

  it('recognises files in both layouts and nothing else', () => {
    expect([v4File, flatFile, words('x'), null].map(mm.isFilePart)).toEqual([true, true, false, false]);
  });

  it('reads the media type under either key, but only on file parts', () => {
    expect(mm.getFileMediaType(v4File)).toBe('image/webp');
    expect(mm.getFileMediaType(flatFile)).toBe('image/webp');
    expect(mm.getFileMediaType({ type: 'note', mimeType: 'image/webp' })).toBeUndefined();
  });

  it('wraps v4 raw base64 into a data URL', () => {
    expect(mm.getFileUrl(v4File)).toBe(asDataUrl('image/webp'));
  });

  it('returns an existing data URL unchanged', () => {
    expect(mm.getFileUrl(flatFile)).toBe(asDataUrl('image/webp'));
  });

  it('hands back something the URL parser accepts, which raw base64 is not', () => {
    expect(new URL(mm.getFileUrl(v4File) ?? '').protocol).toBe('data:');
    expect(() => new URL(RAW)).toThrow();
  });

  it('has no URL for values that are not file parts', () => {
    expect(mm.getFileUrl(words('nope'))).toBeUndefined();
    expect(mm.getFileUrl(null)).toBeUndefined();
  });

  it('builds the same URL from either layout for any base64 body', () => {
    fc.assert(
      fc.property(fc.base64String({ minLength: 4, maxLength: 48 }), (body) => {
        const fromV4 = mm.getFileUrl({ type: 'file', mimeType: 'audio/ogg', data: body });
        const fromFlat = mm.getFileUrl({ type: 'file', mediaType: 'audio/ogg', url: asDataUrl('audio/ogg', body) });

        return fromV4 === fromFlat;
      }),
    );
  });
});

describe('getMessageFlags and hasMessageFlag', () => {
  it('reads metadata.flags', () => {
    expect(mm.getMessageFlags({ metadata: { flags: ['no-store', 'hidden'] } })).toEqual(['no-store', 'hidden']);
  });

  it('reads v4 string annotations as flags', () => {
    expect(mm.getMessageFlags({ annotations: ['no-store', 'hidden'] })).toEqual(['no-store', 'hidden']);
  });

  it('skips non-string annotations', () => {
    expect(mm.getMessageFlags({ annotations: [{ type: 'cost' }, 'no-store', 0] })).toEqual(['no-store']);
  });

  it('uses metadata flags in preference to annotations', () => {
    expect(mm.getMessageFlags({ metadata: { flags: ['hidden'] }, annotations: ['no-store'] })).toEqual(['hidden']);
  });

  it.each([
    ['nothing at all', { role: 'user' }],
    ['only object annotations', { annotations: [{ type: 'cost' }] }],
    ['metadata without flags', { metadata: {} }],
  ])('is empty for %s', (_case, record) => {
    expect(mm.getMessageFlags(record)).toEqual([]);
  });

  it('answers membership the same way in both layouts', () => {
    const flagList = fc.uniqueArray(fc.string({ minLength: 1, maxLength: 8 }), { maxLength: 6 });

    fc.assert(
      fc.property(flagList, fc.string({ maxLength: 8 }), (flags, probe) => {
        const expected = flags.includes(probe);

        return (
          mm.hasMessageFlag({ metadata: { flags } }, probe) === expected &&
          mm.hasMessageFlag({ annotations: flags }, probe) === expected
        );
      }),
    );
  });
});

describe('getMessageAnnotations', () => {
  const recap = { type: 'chatSummary', summary: 'short recap', chatId: 'ch-5' };

  it('turns data-* parts into typed entries', () => {
    const record = { parts: [{ type: 'data-chatSummary', data: { summary: 'short recap', chatId: 'ch-5' } }] };

    expect(mm.getMessageAnnotations(record)).toEqual([recap]);
  });

  it('returns v4 object annotations', () => {
    expect(mm.getMessageAnnotations({ annotations: [recap] })).toEqual([recap]);
  });

  it('puts a primitive data payload under value', () => {
    expect(mm.getMessageAnnotations({ parts: [{ type: 'data-step', data: 9 }] })).toEqual([{ type: 'step', value: 9 }]);
  });

  it('gives equal output for equivalent records in the two layouts', () => {
    const asV4 = { annotations: [{ type: 'cost', value: { cents: 30 } }] };
    const asParts = { parts: [words('x'), { type: 'data-cost', data: { value: { cents: 30 } } }] };

    expect(mm.getMessageAnnotations(asParts)).toEqual(mm.getMessageAnnotations(asV4));
  });

  it('ignores v4 annotations once data parts exist', () => {
    const record = {
      parts: [{ type: 'data-chatSummary', data: { summary: 'newer' } }],
      annotations: [{ type: 'chatSummary', summary: 'older' }],
    };

    expect(mm.getMessageAnnotations(record)).toEqual([{ type: 'chatSummary', summary: 'newer' }]);
  });

  it('leaves out flags and entries without a type', () => {
    const record = { annotations: ['hidden', { type: 'cost' }, { typeless: 1 }, null] };

    expect(mm.getMessageAnnotations(record)).toEqual([{ type: 'cost' }]);
  });

  it('is empty when nothing is annotated', () => {
    expect(mm.getMessageAnnotations({ role: 'assistant' })).toEqual([]);
    expect(mm.getMessageAnnotations({ parts: [words('just words')] })).toEqual([]);
  });
});
