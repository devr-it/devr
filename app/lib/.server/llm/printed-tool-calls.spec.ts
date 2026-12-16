import { describe, expect, it } from 'vitest';
import { MAX_PRINTED_CALLS, parsePrintedToolCalls } from './printed-tool-calls';

const TOOLS = ['project_read_file', 'agent_plan'];
const read = { name: 'project_read_file', parameters: { path: 'src/App.tsx' } };

describe('parsePrintedToolCalls', () => {
  it.each([
    ['an object', JSON.stringify(read)],
    ['a list', JSON.stringify([read])],
    ['two nested lists', JSON.stringify([[read]])],
    ['three nested lists', JSON.stringify([[[read]]])],
    ['a json fence', `\`\`\`json\n${JSON.stringify(read)}\n\`\`\``],
    ['a plain fence', `\`\`\`\n${JSON.stringify([read])}\n\`\`\``],
    ['surrounding whitespace', `\n  ${JSON.stringify(read)}  \n`],
  ])('reads a call printed as %s', (_shape, text) => {
    expect(parsePrintedToolCalls(text, TOOLS)).toEqual([{ name: 'project_read_file', input: { path: 'src/App.tsx' } }]);
  });

  it('keeps several calls in order', () => {
    const text = JSON.stringify([read, { name: 'agent_plan', parameters: {} }]);

    expect(parsePrintedToolCalls(text, TOOLS).map((call) => call.name)).toEqual(['project_read_file', 'agent_plan']);
  });

  it.each([
    ['plain words', 'I will read the file now.'],
    ['words around JSON', `Sure: ${JSON.stringify(read)}`],
    ['an unknown tool', '{"name":"project_drop_database","parameters":{}}'],
    ['extra keys', '{"name":"project_read_file","parameters":{},"why":"x"}'],
    ['parameters as a list', '{"name":"project_read_file","parameters":[]}'],
    ['missing parameters', '{"name":"project_read_file"}'],
    ['a null parameter object', '{"name":"project_read_file","parameters":null}'],
    ['a numeric name', '{"name":1,"parameters":{}}'],
    ['a bad entry in a list', `[${JSON.stringify(read)}, 3]`],
    ['an empty list', '[]'],
    ['too many calls', JSON.stringify(Array(MAX_PRINTED_CALLS + 1).fill(read))],
    ['a JSON string', '"project_read_file"'],
    ['broken JSON', '{"name":'],
  ])('rejects %s', (_label, text) => {
    expect(parsePrintedToolCalls(text, TOOLS)).toEqual([]);
  });

  it('accepts exactly the maximum number of calls', () => {
    expect(parsePrintedToolCalls(JSON.stringify(Array(MAX_PRINTED_CALLS).fill(read)), TOOLS)).toHaveLength(
      MAX_PRINTED_CALLS,
    );
  });

  it('requires the named tool to be among the calls when one is required', () => {
    expect(parsePrintedToolCalls(JSON.stringify(read), TOOLS, 'agent_plan')).toEqual([]);
    expect(
      parsePrintedToolCalls(JSON.stringify([read, { name: 'agent_plan', parameters: {} }]), TOOLS, 'agent_plan'),
    ).toHaveLength(2);
  });
});
