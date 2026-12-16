import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { normalizeTextToolCalls, partialMarkerLength, type TextFileWrite } from './text-tool-calls';

const render = (_key: string, writes: TextFileWrite[]) =>
  writes.map((write) => `[write ${write.filePath}: ${write.content}]`).join('');

const run = (input: string, isFinal = true) => normalizeTextToolCalls(input, isFinal, render);

const NOTICE = 'unsupported tool call';

describe('printed tool calls', () => {
  it('leaves plain text untouched', () => {
    expect(run('Hello there')).toBe('Hello there');
  });

  it('turns a native write call into a file write', () => {
    expect(run('Done: <|tool_call_start|>write(path="src/a.txt", content="one\\ntwo")<|tool_call_end|> ok')).toBe(
      'Done: [write /home/project/src/a.txt: one\ntwo] ok',
    );
  });

  it('turns an xml write call into a file write', () => {
    const call =
      '<tool_call><function=write_file><parameter=path>\nb.md\n</parameter><parameter=content>\n# B\n</parameter></function></tool_call>';
    expect(run(call)).toBe('[write /home/project/b.md: # B]');
  });

  it('replaces a call that writes nothing with a notice', () => {
    expect(run('<tool_call><function=search>{"q":"x"}</function></tool_call>')).toContain(NOTICE);
    expect(run('<|tool_call_start|>delete(path="a")<|tool_call_end|>')).toContain(NOTICE);
  });

  it('passes a stable key per call to the renderer', () => {
    const keys: string[] = [];
    const call = '<|tool_call_start|>write(path="a", content="b")<|tool_call_end|>';

    normalizeTextToolCalls(`x${call}`, true, (key, writes) => {
      keys.push(key);
      return render(key, writes);
    });

    expect(keys).toEqual(['1:native:write(path="a", content="b")']);
  });
});

describe('while streaming', () => {
  it('holds a tail that may become a marker until the next chunk', () => {
    expect(run('Text <', false)).toBe('Text ');
    expect(run('Text <|tool_ca', false)).toBe('Text ');
    expect(run('Text <tool_c', false)).toBe('Text ');
  });

  it('holds an unfinished call, and explains it if the message ends inside it', () => {
    expect(run('Before <tool_call><function=write>', false)).toBe('Before ');
    expect(run('Before <tool_call><function=write>', true)).toContain(NOTICE);
  });

  it('shows a final "<" or "<t" as text, not as a broken call', () => {
    expect(run('Use a < b', true)).toBe('Use a < b');
    expect(run('Compare: x <', true)).toBe('Compare: x <');
    expect(run('Then <t', true)).toBe('Then <t');
    expect(run('Then <tool_ca', true)).toBe('Then <tool_ca');
  });

  it('measures the longest tail that starts a marker', () => {
    expect(partialMarkerLength('abc')).toBe(0);
    expect(partialMarkerLength('a <')).toBe(1);
    expect(partialMarkerLength('a <|tool')).toBe(6);
    expect(partialMarkerLength('a <tool_call')).toBe(10);
    expect(partialMarkerLength('<', 1)).toBe(0);
  });

  it('only ever extends its earlier output as the message grows (property)', () => {
    const pieces = fc.constantFrom(
      'text ',
      '<',
      '<t',
      '<|tool_call_start|>write(path="a.txt", content="x")<|tool_call_end|>',
      '<tool_call><function=write>{"path":"b.txt","content":"y"}</function></tool_call>',
      ' < b',
    );

    fc.assert(
      fc.property(fc.array(pieces, { maxLength: 6 }), fc.nat(), (parts, cutSeed) => {
        const message = parts.join('');
        const cut = message.length === 0 ? 0 : cutSeed % (message.length + 1);
        const earlier = run(message.slice(0, cut), false);

        expect(run(message, false).startsWith(earlier)).toBe(true);
        expect(run(message, true).startsWith(run(message, false))).toBe(true);
      }),
    );
  });
});
