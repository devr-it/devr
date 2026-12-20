/*
 * Loading old chats: which stored records count as the v4 layout, how each
 * v4 piece is carried into the parts layout, and how the readers behave on
 * the odd records that real storage contains.
 */
import { it, describe, expect } from 'vitest';
import * as mm from './messageMigration';
import * as live from '~/lib/common/messages/conversation';

const PIXEL = 'iVBORw0KGgoAAAANSUhEUg==';
const pixelUrl = (mime: string) => `data:${mime};base64,${PIXEL}`;

const say = (words: unknown) => ({ type: 'text', text: words });
const think = (words: string) => ({ type: 'reasoning', text: words });

/** A stored v4 record; only the fields a case cares about need to be given. */
function legacy(extra: Partial<mm.LegacyV4Message> = {}): mm.LegacyV4Message {
  return { id: 'rec-9', role: 'assistant', content: '', ...extra };
}

const migratedParts = (extra: Partial<mm.LegacyV4Message>) => mm.migrateLegacyMessage(legacy(extra)).parts;

function wrappedCall(stage: 'partial-call' | 'call' | 'result', more: Record<string, unknown> = {}) {
  const wrapper = 'tool-invocation';

  return {
    type: wrapper,
    toolInvocation: { toolCallId: 'inv-3', toolName: 'patch_text', args: { file: 'notes.md' }, state: stage, ...more },
  };
}

describe('isLegacyV4Message: records that need migrating', () => {
  const needsWork: Array<[string, unknown]> = [
    ['missing parts', { id: 'q', role: 'user', content: 'morning' }],
    ['parts explicitly null', { id: 'q', role: 'user', parts: null }],
    ['a wrapped tool call', { parts: [{ type: 'tool-invocation', toolInvocation: { toolName: 'ls' } }] }],
    ['reasoning under the old key', { parts: [{ type: 'reasoning', reasoning: 'hmm, let me see' }] }],
    ['an old source entry', { parts: [{ type: 'source', source: { url: 'https://docs.invalid' } }] }],
    ['a file keyed by mimeType', { parts: [{ type: 'file', mimeType: 'image/png', url: 'y' }] }],
    ['a file holding raw data', { parts: [{ type: 'file', mediaType: 'image/png', data: PIXEL }] }],
    ['any part with args', { parts: [{ type: 'whatever', args: [] }] }],
    ['any part with a result', { parts: [{ type: 'whatever', result: 'done' }] }],
    ['a part holding toolInvocation', { parts: [say('fine'), { type: 'odd', toolInvocation: {} }] }],
  ];

  it.each(needsWork)('flags %s', (_why, record) => {
    expect(mm.isLegacyV4Message(record)).toBe(true);
  });
});

describe('isLegacyV4Message: records already in the parts layout', () => {
  const upToDate: Array<[string, unknown]> = [
    ['plain text', { parts: [say('morning')] }],
    ['no parts yet', { parts: [] }],
    ['a flat tool call', { parts: [{ type: 'tool-ls', toolCallId: 'k', input: {}, state: 'input-available' }] }],
    ['reasoning stored as text', { parts: [{ type: 'reasoning', text: 'pondering', state: 'done' }] }],
    [
      'a file with mediaType and url',
      { parts: [{ type: 'file', mediaType: 'image/png', url: pixelUrl('image/png') }] },
    ],
    ['garbage entries', { parts: [null, 12, 'loose words'] }],
  ];

  it.each(upToDate)('accepts %s', (_why, record) => {
    expect(mm.isLegacyV4Message(record)).toBe(false);
  });

  it('refuses primitives and parts that are not an array', () => {
    const notRecords = [undefined, null, 0, 'chat', false];

    expect(notRecords.map((value) => mm.isLegacyV4Message(value))).toEqual(notRecords.map(() => false));
    expect(mm.isLegacyV4Message({ parts: { type: 'text', text: 'lonely' } })).toBe(false);
  });
});

describe('migrateLegacyMessage: text and reasoning', () => {
  it('wraps string content in one text part', () => {
    expect(mm.migrateLegacyMessage(legacy({ role: 'user', content: 'make a kanban board' }))).toEqual({
      id: 'rec-9',
      role: 'user',
      parts: [say('make a kanban board')],
    });
  });

  it('treats content as a duplicate when the parts already hold text', () => {
    expect(migratedParts({ content: 'stale duplicate', parts: [say('the real words')] })).toEqual([
      say('the real words'),
    ]);
  });

  it('appends content after other parts when none of them is text', () => {
    expect(migratedParts({ content: 'final reply', parts: [{ type: 'step-start' }] })).toEqual([
      { type: `step-${'start'}` },
      say('final reply'),
    ]);
  });

  it('adds no text part for blank or absent content', () => {
    expect(migratedParts({ content: '' })).toEqual([]);
    expect(mm.migrateLegacyMessage({ id: 'bare', role: 'user' }).parts).toEqual([]);
  });

  it('fills in an empty string for a text part that lost its words', () => {
    expect(migratedParts({ parts: [{ type: 'text' }] })).toEqual([say('')]);
  });

  it('moves old reasoning into text and discards empty reasoning', () => {
    const parts = migratedParts({
      parts: [
        { type: 'reasoning', reasoning: 'weigh both options' },
        { type: 'reasoning', reasoning: '' },
        say('option two wins'),
      ],
    });

    expect(parts).toEqual([think('weigh both options'), say('option two wins')]);
  });

  it('builds parts from top-level reasoning and toolInvocations when the record has no parts', () => {
    const parts = migratedParts({
      content: 'all set',
      reasoning: 'look first',
      toolInvocations: [{ toolCallId: 'f1', toolName: 'find', args: { term: 'todo' }, state: 'call' }],
    });

    expect(parts).toEqual([
      think('look first'),
      { type: 'tool-find', toolCallId: 'f1', input: { term: 'todo' }, state: 'input-available' },
      say('all set'),
    ]);
  });

  it('ignores the top-level fields once parts exist', () => {
    const parts = migratedParts({
      reasoning: 'never shown',
      toolInvocations: [{ toolCallId: 'z', toolName: 'nope', args: 1, state: 'call' }],
      parts: [say('survives')],
    });

    expect(parts).toEqual([say('survives')]);
  });
});

describe('migrateLegacyMessage: tool calls', () => {
  it('flattens a finished call and puts the tool name in the type', () => {
    expect(migratedParts({ parts: [wrappedCall('result', { result: 'patched' })] })).toEqual([
      {
        type: 'tool-patch_text',
        toolCallId: 'inv-3',
        input: { file: 'notes.md' },
        output: 'patched',
        state: ['output', 'available'].join('-'),
      },
    ]);
  });

  it('translates each v4 stage and keeps output only for results', () => {
    const [early, waiting] = migratedParts({
      parts: [wrappedCall('partial-call', { result: 'too soon' }), wrappedCall('call')],
    });

    expect(early).toEqual({
      type: 'tool-patch_text',
      toolCallId: 'inv-3',
      input: { file: 'notes.md' },
      state: 'input-streaming',
    });
    expect('output' in waiting).toBe(false);
    expect(waiting).toMatchObject({ state: 'input-available' });
  });

  it('leaves input off a call that had no arguments', () => {
    const [part] = migratedParts({ parts: [wrappedCall('call', { args: undefined })] });

    expect(Object.keys(part)).not.toContain('input');
  });

  it('drops an empty tool-invocation wrapper', () => {
    expect(migratedParts({ parts: [{ type: 'tool-invocation' }] })).toEqual([]);
  });

  it('rescues an unknown part shaped like a flat call', () => {
    const parts = migratedParts({
      parts: [
        { type: 'ancient', toolName: 'ship', toolCallId: 's9', args: 'in', result: 'out', state: 'output-error' },
      ],
    });

    expect(parts).toEqual([{ type: 'tool-ship', toolCallId: 's9', input: 'in', output: 'out', state: 'output-error' }]);
  });

  it('rescues loose text from an unknown part and drops the rest', () => {
    const parts = migratedParts({
      parts: [{ type: 'memo', text: 'rescued words' }, { type: 'riddle', args: 0 }, null, 'stray'],
    });

    expect(parts).toEqual([say('rescued words')]);
  });
});

describe('migrateLegacyMessage: files, attachments and sources', () => {
  it('turns raw base64 into a data URL that the URL parser accepts', () => {
    const [file] = migratedParts({
      parts: [{ type: 'file', mimeType: 'image/png', data: PIXEL, filename: 'tiny.png' }],
    }) as Array<{ url: string }>;

    expect(file).toEqual({ type: 'file', mediaType: 'image/png', filename: 'tiny.png', url: pixelUrl('image/png') });
    expect(new URL(file.url).protocol).toBe('data:');
  });

  it('does not double-wrap a payload that is already a data URL', () => {
    const [file] = migratedParts({ parts: [{ type: 'file', mimeType: 'image/png', data: pixelUrl('image/png') }] });

    expect(file).toMatchObject({ url: pixelUrl('image/png') });
  });

  it('throws away files missing a media type or a payload', () => {
    const parts = migratedParts({
      parts: [
        { type: 'file', data: PIXEL, args: 2 },
        { type: 'file', mimeType: 'image/png' },
      ],
    });

    expect(parts).toEqual([]);
  });

  it('adds attachments as file parts after the text, skipping ones without a URL', () => {
    const parts = migratedParts({
      role: 'user',
      content: 'see attached',
      experimental_attachments: [
        { name: 'mock.png', contentType: 'image/png', url: pixelUrl('image/png') },
        { name: 'empty.png', contentType: 'image/png', url: '' },
      ],
    });

    expect(parts).toEqual([
      say('see attached'),
      { type: 'file', mediaType: 'image/png', filename: 'mock.png', url: pixelUrl('image/png') },
    ]);
  });

  it('converts sources to source-url parts, falling back to the URL as id', () => {
    const parts = migratedParts({
      parts: [
        { type: 'source', source: { id: 'ref-a', url: 'https://one.invalid', title: 'One' } },
        { type: 'source', source: { url: 'https://two.invalid' } },
        { type: 'source', source: {} },
        { type: 'source' },
      ],
    });

    expect(parts).toEqual([
      { type: 'source-url', sourceId: 'ref-a', url: 'https://one.invalid', title: 'One' },
      { type: 'source-url', sourceId: 'https://two.invalid', url: 'https://two.invalid' },
    ]);
  });
});

describe('migrateLegacyMessage: annotations and the remaining fields', () => {
  it('sends string annotations to flags and typed objects to trailing data parts', () => {
    const migrated = mm.migrateLegacyMessage(
      legacy({
        content: 'yo',
        annotations: ['no-store', { type: 'cost', cents: 4 }, { untyped: 1 }, { type: '' }, ['inner'], 99],
      }),
    );

    expect(migrated.parts).toEqual([say('yo'), { type: 'data-cost', data: { cents: 4 } }]);
    expect(migrated.metadata).toStrictEqual({ flags: ['no-store'] });
  });

  it('adds no metadata key when there are neither flags nor existing metadata', () => {
    const migrated = mm.migrateLegacyMessage(legacy({ content: 'yo', annotations: [{ type: 'cost' }] }));

    expect(Object.keys(migrated)).not.toContain('metadata');
  });

  it('keeps metadata the record already had and merges flags into it', () => {
    expect(mm.migrateLegacyMessage(legacy({ metadata: { provider: 'p1' } })).metadata).toEqual({ provider: 'p1' });
    expect(mm.migrateLegacyMessage(legacy({ metadata: { provider: 'p1' }, annotations: ['hidden'] })).metadata).toEqual(
      { provider: 'p1', flags: ['hidden'] },
    );
  });

  it('carries name, function_call and timestamp across and drops other stray keys', () => {
    const record = {
      ...legacy({ content: 'z', name: 'helper', function_call: { fn: 'go' }, timestamp: 1700 }),
      junk: 1,
    };

    expect(mm.migrateLegacyMessage(record as mm.LegacyV4Message)).toEqual({
      id: 'rec-9',
      role: 'assistant',
      parts: [say('z')],
      name: 'helper',
      function_call: { fn: 'go' },
      timestamp: 1700,
    });
  });

  it('makes a data-role record an assistant message with its payload as the last part', () => {
    const migrated = mm.migrateLegacyMessage({
      id: 'dr',
      role: 'data',
      data: { phase: 'b' },
      annotations: [{ type: 'meter', level: 3 }],
    });

    expect(migrated.role).toBe('assistant');
    expect(migrated.parts).toEqual([
      { type: 'data-meter', data: { level: 3 } },
      { type: 'data-message', data: { phase: 'b' } },
    ]);
  });

  it('adds no payload part to a data-role record without data', () => {
    expect(mm.migrateLegacyMessage({ id: 'dr', role: 'data' }).parts).toEqual([]);
  });

  it('keeps system and user roles as they were', () => {
    expect(mm.migrateLegacyMessage(legacy({ role: 'system', content: 'rules' })).role).toBe('system');
    expect(mm.migrateLegacyMessage(legacy({ role: 'user', content: 'ask' })).role).toBe('user');
  });

  it('yields a record that is no longer legacy and that a second pass leaves alone', () => {
    const first = mm.migrateLegacyMessage(
      legacy({
        content: 'reply',
        annotations: ['hidden'],
        parts: [
          { type: 'reasoning', reasoning: 'because' },
          { type: 'tool-invocation', toolInvocation: { toolCallId: 'k1', toolName: 'peek', args: {}, state: 'call' } },
        ],
      }),
    );

    expect(mm.isLegacyV4Message(first)).toBe(false);
    expect(mm.migrateLegacyMessages([first])).toEqual([first]);
  });
});

describe('migrateLegacyMessages over a stored list', () => {
  it('upgrades legacy entries and hands current ones back by identity', () => {
    const fresh = { id: 'f', role: 'user', parts: [say('new style')] };
    const [upgraded, same] = mm.migrateLegacyMessages([{ id: 'o', role: 'assistant', content: 'old style' }, fresh]);

    expect(upgraded).toEqual({ id: 'o', role: 'assistant', parts: [say('old style')] });
    expect(same).toBe(fresh);
  });

  it.each([undefined, null, 'list', { 0: 'first' }, 17])('returns [] for the non-array %j', (input) => {
    expect(mm.migrateLegacyMessages(input)).toEqual([]);
  });
});

describe('text readers', () => {
  const blend = {
    content: 'shadowed',
    parts: [think('quiet thought'), say('Good '), { type: 'tool-ls', toolCallId: 'j' }, say('evening')],
  };

  it('joins all text for getMessageText and takes only the first for getFirstTextPart', () => {
    expect(live.getMessageText(blend)).toBe('Good evening');
    expect(live.getFirstTextPart(blend)).toBe('Good ');
  });

  it('falls back to array content and then to string content', () => {
    const arrayBody = { content: [{ type: 'image' }, say('left'), say('right')] };

    expect([live.getMessageText(arrayBody), live.getFirstTextPart(arrayBody)]).toEqual(['leftright', 'left']);
    expect(live.getMessageText({ parts: [], content: 'flat words' })).toBe('flat words');
    expect(live.getFirstTextPart({ content: 'flat words' })).toBe('flat words');
  });

  it('gives an empty string wherever no text exists', () => {
    expect(live.getMessageText({ id: 'void' })).toBe('');
    expect(live.getMessageText({ parts: [{ type: 'step-start' }, think('only this')] })).toBe('');
    expect(live.getFirstTextPart({ parts: [say(8)] })).toBe('');
    expect(live.getFirstTextPart({ content: 8 })).toBe('');
  });

  it('getMessageParts returns parts first, then array content, and undefined for a string body', () => {
    const own = [say('mine')];
    const old = [say('theirs')];

    expect(live.getMessageParts({ parts: own, content: old })).toBe(own);
    expect(live.getMessageParts({ parts: [], content: old })).toBe(old);
    expect(live.getMessageParts({ content: 'flat' })).toBeUndefined();
  });
});

describe('getReasoningText across layouts', () => {
  it('concatenates reasoning from parts then array content and trims the ends', () => {
    const message = {
      parts: [think('  first, '), say('ignored'), { type: 'reasoning', reasoning: 'second  ' }],
      content: [think(' third')],
    };

    expect(live.getReasoningText(message)).toBe('first, second   third');
  });

  it('uses the top-level reasoning only when the parts give nothing', () => {
    expect(live.getReasoningText({ reasoning: 'from the top' })).toBe('from the top');
    expect(live.getReasoningText({ parts: [think('    ')], reasoning: 'backup' })).toBe('backup');
    expect(live.getReasoningText({ parts: [{ type: 'reasoning' }] })).toBe('');
  });
});

describe('tool and file readers on awkward input', () => {
  it('does not mistake the v4 wrapper for a tool named "invocation"', () => {
    expect(live.getToolName({ type: 'tool-invocation' })).toBeUndefined();
    expect(live.getToolName({ type: 'tool-invocation', toolInvocation: { toolName: 'cat' } })).toBe('cat');
    expect(live.getToolName({ type: 'dynamic-tool', toolName: 'linked' })).toBe('linked');
    expect(live.isToolPart({ type: 'tool-invocation' })).toBe(true);
    expect(live.isToolPart(say('no'))).toBe(false);
  });

  it('passes unknown state strings through, even prototype names', () => {
    expect(live.getToolState({ state: 'hasOwnProperty' })).toBe('hasOwnProperty');
    expect(live.getToolState({ state: 0 })).toBeUndefined();
    expect(live.getToolState(undefined)).toBeUndefined();
  });

  it('getFileUrl returns the raw payload when no media type is known', () => {
    expect(live.getFileUrl({ type: 'file', data: PIXEL })).toBe(PIXEL);
    expect(live.getFileUrl({ type: 'file', mediaType: 'image/png', url: 3 })).toBeUndefined();
    expect(live.getFileUrl({ type: 'note', url: 'q' })).toBeUndefined();
  });
});

describe('flags and annotations readers', () => {
  it('prefers metadata flags over annotations and keeps only strings', () => {
    expect(live.getMessageFlags({ metadata: { flags: ['no-store', 2] }, annotations: ['hidden'] })).toEqual([
      'no-store',
    ]);
    expect(live.getMessageFlags({ metadata: { unrelated: 1 }, annotations: ['hidden', { type: 'k' }] })).toEqual([
      'hidden',
    ]);
    expect(live.getMessageFlags({ id: 'plain' })).toEqual([]);
  });

  it('spreads object payloads of data parts and wraps everything else under value', () => {
    const message = {
      parts: [
        say('body'),
        { type: 'data-tokens', data: { input: 5, output: 6 } },
        { type: 'data-phase', data: 'midway' },
        { type: 'data-ids', data: ['a', 'b'] },
      ],
      annotations: [{ type: 'shadowed' }],
    };

    expect(live.getMessageAnnotations(message)).toEqual([
      { type: 'tokens', input: 5, output: 6 },
      { type: 'phase', value: 'midway' },
      { type: 'ids', value: ['a', 'b'] },
    ]);
  });

  it('falls back to typed object annotations when no data parts exist', () => {
    const message = {
      parts: [say('body')],
      annotations: ['hidden', { type: 'recap', text: 'short' }, { nameless: 1 }, null, [{ type: 'buried' }]],
    };

    expect(live.getMessageAnnotations(message)).toEqual([{ type: 'recap', text: 'short' }]);
    expect(live.getMessageAnnotations({ annotations: 'not a list' })).toEqual([]);
  });
});

describe('built-in tool history', () => {
  it('upgrades a saved plan and edit without changing the original, tool content or call IDs', () => {
    const input = { path: 'project_read_file', content: 'web_fetch' };
    const plan = { type: 'tool-agent_plan', toolCallId: 'p' };
    const edit = { type: 'tool-project_write_file', toolCallId: 'e', input };
    const old = { id: 'm', role: 'assistant', parts: [plan, edit] };
    const [current] = mm.migrateLegacyMessages([old]);
    expect(current.parts).toEqual([
      { ...plan, type: 'tool-build_plan' },
      { ...edit, type: 'tool-workspace_write_file' },
    ]);
    expect(live.getToolName(edit)).toBe('workspace_write_file');
    expect(old.parts[1].type).toBe('tool-project_write_file');
    expect(mm.migrateLegacyMessages([current])[0]).toBe(current);
  });

  it('leaves connector names and ordinary content alone', () => {
    const dynamic = { type: 'dynamic-tool', toolName: 'web_search', toolCallId: 'external' };
    const text = { type: 'text', text: 'agent_complete' };
    const custom = { type: 'tool-project_external', toolCallId: 'custom' };
    const message = { role: 'assistant', parts: [dynamic, text, custom] };
    expect(mm.migrateLegacyMessages([message])[0]).toBe(message);
    expect(live.getToolName(dynamic)).toBe('web_search');
    expect(live.getToolName(custom)).toBe('project_external');
  });

  it('reads legacy wrapped calls', () => {
    const wrapped = {
      type: 'tool-invocation',
      toolInvocation: { toolName: 'agent_complete', toolCallId: 'x', state: 'call', args: {} },
    };
    expect(live.getToolName(wrapped)).toBe('build_finish');

    const [message] = mm.migrateLegacyMessages([{ role: 'assistant', parts: [wrapped] }]);
    expect(message.parts[0]).toMatchObject({ type: 'tool-build_finish', toolCallId: 'x' });
  });
});

it('preserves no-store when imported annotations also mark a message hidden', () => {
  const saved = mm.migrateLegacyMessage({
    id: 'm',
    role: 'assistant',
    content: 'private',
    metadata: { flags: ['no-store'] },
    annotations: ['hidden'],
  });
  expect(saved.metadata?.flags).toEqual(['no-store', 'hidden']);
});
