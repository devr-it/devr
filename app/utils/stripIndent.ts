/** Trims every line, drops leading blank space and one trailing newline. */
function flattenIndentation(text: string): string {
  const trimmedLines = text.split('\n').map((row) => row.trim());
  return trimmedLines
    .join('\n')
    .trimStart()
    .replace(/[\r\n]$/, '');
}

/**
 * Removes indentation from multi-line text. Works on a plain string or as a
 * template tag, where interpolated `null`/`undefined` values become empty.
 */
export function stripIndents(value: string): string;
export function stripIndents(strings: TemplateStringsArray, ...values: any[]): string;
export function stripIndents(source: string | TemplateStringsArray, ...values: any[]): string {
  if (typeof source === 'string') {
    return flattenIndentation(source);
  }

  let joined = '';

  source.forEach((chunk, index) => {
    joined += chunk + (values[index] ?? '');
  });

  return flattenIndentation(joined);
}
