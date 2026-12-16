/*
 * Text edits behind the project file tools. Both keep the file's own line
 * endings: Windows (CRLF) files stay CRLF even when the model writes plain \n.
 */

const TRAILING_BREAK = /\r?\n$/;
const ANY_BREAK = /\r?\n/g;

/** Lines with their line break still attached (the last one may have none). */
const linesOf = (text: string): string[] => text.split(/(?<=\n)/);

const dropBreak = (line: string) => line.replace(TRAILING_BREAK, '');

/** "1: first line", "2: second line", ... as shown to the model by a numbered read. */
export function numberProjectLines(content: string) {
  return linesOf(content).map((line, at) => `${at + 1}: ${dropBreak(line)}`);
}

/** Swaps lines start..end (1-based, inclusive) for newText. Empty newText deletes them. */
export function replaceProjectLines(content: string, { start, end }: { start: number; end: number }, newText: string) {
  const all = linesOf(content);
  const count = all.length;

  if (end < start || end > count) {
    throw new Error(
      `Patch conflict: requested lines ${start} through ${end}, but the file has ${count} numbered lines. ` +
        'Read the file again with numbered: true and select lines within its lineCount, inclusive.',
    );
  }

  const before = all.slice(0, start - 1).join('');
  const after = all.slice(end).join('');

  if (!newText) {
    return before + after;
  }

  // The break style comes from the edited lines, or from the line just above them.
  const sample = all.slice(start - 1, end).find((line) => line.endsWith('\n')) ?? all[start - 2];
  const lineBreak = sample?.endsWith('\r\n') ? '\r\n' : '\n';
  const lastBreak = TRAILING_BREAK.exec(all[end - 1])?.[0] ?? '';

  return before + dropBreak(newText).replace(ANY_BREAK, lineBreak) + lastBreak + after;
}

/** Offset in `text` of the character at `offset` once every CRLF in `text` counts as one character. */
function offsetWithCrlf(text: string, offset: number): number {
  let at = 0;

  for (let seen = 0; seen < offset; seen++) {
    at += text.startsWith('\r\n', at) ? 2 : 1;
  }

  return at;
}

/** Replaces the single occurrence of oldText; line endings are ignored while searching. */
export function replaceProjectText(content: string, oldText: string, newText: string) {
  const flat = (text: string) => text.replaceAll('\r\n', '\n');
  const haystack = flat(content);
  const needle = flat(oldText);
  const found = haystack.indexOf(needle);

  if (found < 0) {
    throw new Error(
      'Patch conflict: oldText was not found. Use project_read_file with numbered: true, ' +
        'then use project_replace_lines with the returned revision and the intended lines.',
    );
  }

  if (haystack.includes(needle, found + 1)) {
    throw new Error('Patch conflict: oldText is ambiguous; it must match exactly once.');
  }

  const from = offsetWithCrlf(content, found);
  const to = offsetWithCrlf(content, found + needle.length);
  const matched = content.slice(from, to);

  // When the file's endings differ from oldText's, write newText with the file's endings.
  const fileBreak = matched === oldText ? undefined : /\r?\n/.exec(matched)?.[0];
  const inserted = fileBreak ? newText.replace(ANY_BREAK, fileBreak) : newText;

  return content.slice(0, from) + inserted + content.slice(to);
}
