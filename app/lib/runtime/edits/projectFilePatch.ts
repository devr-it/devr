/** Index the original UTF-16 offsets so an edit never rewrites untouched newlines. */
function offsets(source: string) {
  const starts = [0];

  let newline = source.indexOf('\n');

  while (newline >= 0 && newline + 1 < source.length) {
    starts.push(newline + 1);
    newline = source.indexOf('\n', newline + 1);
  }
  starts.push(source.length);

  return starts;
}

export function numberProjectLines(source: string) {
  const index = offsets(source);
  return index.slice(1).map((end, i) => i + 1 + ': ' + source.slice(index[i], end).replace(/\r?\n$/, ''));
}

export function replaceProjectLines(source: string, range: { start: number; end: number }, replacement: string) {
  const index = offsets(source);
  const { start, end } = range;

  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || start > end || end >= index.length) {
    throw new Error(
      `Patch conflict: lines ${start} to ${end} are outside the file, which ends at line ${index.length - 1}. Take the numbers from a new read with numbered: true.`,
    );
  }

  const left = source.slice(0, index[start - 1]);
  const right = source.slice(index[end]);

  if (!replacement) {
    return left + right;
  }

  const removed = source.slice(index[start - 1], index[end]);
  const ending = removed.match(/\r?\n$/)?.[0] ?? '';
  const separator = removed.match(/\r?\n/)?.[0] ?? (left.endsWith('\r\n') ? '\r\n' : '\n');

  return (
    left +
    replacement
      .replace(/\r?\n$/, '')
      .split(/\r?\n/)
      .join(separator) +
    ending +
    right
  );
}

export function replaceProjectText(source: string, pattern: string, replacement: string) {
  const normalized = source.replaceAll('\r\n', '\n');
  const sought = pattern.replaceAll('\r\n', '\n');
  const start = normalized.indexOf(sought);

  if (!sought || start < 0) {
    throw new Error(
      'Patch conflict: the file does not contain oldText. Read it with workspace_read_file and numbered: true, and make the change by line number with workspace_replace_lines and that revision.',
    );
  }

  if (start !== normalized.lastIndexOf(sought)) {
    throw new Error(
      'Patch conflict: oldText is ambiguous: the file has it more than once. Include more of the lines around it.',
    );
  }

  let from = start;
  let to = start + sought.length;

  if (source.length !== normalized.length) {
    for (let at = source.indexOf('\r\n'); at >= 0 && at < to; at = source.indexOf('\r\n', at + 2)) {
      if (at < from) {
        from++;
      }

      to++;
    }
  }

  const original = source.slice(from, to);
  const style = original !== pattern && original.match(/\r?\n/)?.[0];

  return source.slice(0, from) + (style ? replacement.split(/\r?\n/).join(style) : replacement) + source.slice(to);
}
