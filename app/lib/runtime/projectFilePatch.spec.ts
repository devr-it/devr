import { describe, expect, it } from 'vitest';
import { numberProjectLines, replaceProjectLines, replaceProjectText } from './projectFilePatch';

describe('numberProjectLines', () => {
  it('numbers each line from 1 without its line break', () => {
    expect(numberProjectLines('a\r\nb\nc')).toEqual(['1: a', '2: b', '3: c']);
  });

  it('gives a trailing break no extra line', () => {
    expect(numberProjectLines('only\n')).toEqual(['1: only']);
  });
});

describe('replaceProjectLines', () => {
  it('swaps an inclusive range and keeps the last line break', () => {
    expect(replaceProjectLines('one\ntwo\nthree\n', { start: 2, end: 3 }, 'TWO\nTHREE\n')).toBe('one\nTWO\nTHREE\n');
  });

  it('writes new lines with the file’s CRLF endings', () => {
    expect(replaceProjectLines('a\r\nb\r\nc', { start: 2, end: 2 }, 'x\ny')).toBe('a\r\nx\r\ny\r\nc');
  });

  it('takes the break style from the line above when the range has none', () => {
    expect(replaceProjectLines('a\r\nb', { start: 2, end: 2 }, 'x\ny')).toBe('a\r\nx\r\ny');
  });

  it('deletes the lines when the new text is empty', () => {
    expect(replaceProjectLines('a\nb\nc\n', { start: 2, end: 2 }, '')).toBe('a\nc\n');
  });

  it('refuses a range past the end or backwards', () => {
    expect(() => replaceProjectLines('a\nb', { start: 2, end: 9 }, 'x')).toThrow(
      'requested lines 2 through 9, but the file has 2 numbered lines',
    );
    expect(() => replaceProjectLines('a\nb', { start: 2, end: 1 }, 'x')).toThrow('Patch conflict');
  });
});

describe('replaceProjectText', () => {
  it('replaces the one exact match', () => {
    expect(replaceProjectText('let a = 1;\nlet b = 2;\n', 'b = 2', 'b = 3')).toBe('let a = 1;\nlet b = 3;\n');
  });

  it('finds LF text in a CRLF file and writes the replacement with CRLF', () => {
    expect(replaceProjectText('x\r\nold1\r\nold2\r\ny', 'old1\nold2', 'new1\nnew2')).toBe('x\r\nnew1\r\nnew2\r\ny');
  });

  it('keeps newText as given when oldText already used the file’s endings', () => {
    expect(replaceProjectText('a\r\nb', 'a\r\nb', 'c\nd')).toBe('c\nd');
  });

  it('maps offsets past earlier CRLFs correctly', () => {
    expect(replaceProjectText('1\r\n2\r\n3\r\nfind me', 'find', 'found')).toBe('1\r\n2\r\n3\r\nfound me');
  });

  it('rejects missing and repeated matches', () => {
    expect(() => replaceProjectText('abc', 'zzz', 'y')).toThrow('oldText was not found');
    expect(() => replaceProjectText('aa', 'a', 'b')).toThrow('ambiguous');
  });
});
