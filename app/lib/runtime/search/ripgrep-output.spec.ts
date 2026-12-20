import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { hitFromLine, LineCollector, ripgrepArguments, utf16IndexOfByte } from './ripgrep-output';

describe('command line', () => {
  it('searches literally, as JSON, inside the sandbox, with the query after "--"', () => {
    const args = ripgrepArguments({ query: '--files', path: 'src', caseInsensitive: false });

    expect(args.slice(0, 3)).toEqual(['rg', '--json', '--fixed-strings']);
    expect(args.slice(-3)).toEqual(['--', '--files', 'project/src']);
    expect(args).not.toContain('--ignore-case');
  });

  it('searches the whole project for "." and can ignore case', () => {
    const args = ripgrepArguments({ query: 'x', path: '.', caseInsensitive: true });

    expect(args.at(-1)).toBe('project/');
    expect(args).toContain('--ignore-case');
    expect(args).toEqual(expect.arrayContaining(['--glob', '!**/node_modules/**']));
  });
});

describe('byte offsets', () => {
  it('maps UTF-8 byte offsets to string indexes', () => {
    expect(utf16IndexOfByte('abc', 2)).toBe(2);
    expect(utf16IndexOfByte('é=1', 2)).toBe(1);
    expect(utf16IndexOfByte('😀x', 4)).toBe(2);
    expect(utf16IndexOfByte('ab', 10)).toBe(2);
  });

  it('agrees with TextEncoder on every character boundary (property)', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme' }), (text) => {
        let bytes = 0;
        let index = 0;

        for (const character of text) {
          expect(utf16IndexOfByte(text, bytes)).toBe(index);
          bytes += new TextEncoder().encode(character).byteLength;
          index += character.length;
        }
      }),
    );
  });
});

describe('match lines', () => {
  const match = JSON.stringify({
    type: 'match',
    data: {
      path: { text: 'project/src/é.ts' },
      lines: { text: 'const café = 1;\n' },
      line_number: 3,
      submatches: [
        { start: 6, end: 11, match: { text: 'café' } },
        { start: 0, end: 0, match: {} },
      ],
    },
  });

  it('reads a match with its path, line and character range', () => {
    expect(hitFromLine(match)).toEqual({
      path: 'src/é.ts',
      line: 3,
      text: 'const café = 1;\n',
      matchCharStart: 6,
      matchCharEnd: 10,
      matches: ['café'],
    });
  });

  it('ignores other events and garbage', () => {
    expect(hitFromLine('{"type":"begin","data":{"path":{"text":"project/a"}}}')).toBeUndefined();
    expect(hitFromLine('{"type":"match","data":{}}')).toBeUndefined();
    expect(hitFromLine('rg: error')).toBeUndefined();
    expect(hitFromLine('null')).toBeUndefined();
  });
});

describe('line collector', () => {
  it('joins lines split across chunks and flushes the last one', () => {
    const lines = new LineCollector();

    expect(lines.push('one\ntw')).toEqual(['one']);
    expect(lines.push('o\n\nthr')).toEqual(['two']);
    expect(lines.end()).toEqual(['thr']);
    expect(lines.end()).toEqual([]);
  });
});
