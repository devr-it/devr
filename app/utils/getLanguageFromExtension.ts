/** Highlighter grammar for each file extension we recognise; extensions are lower-case. */
const GRAMMAR_BY_EXTENSION = new Map<string, string>([
  ['js', 'javascript'],
  ['ts', 'typescript'],
  ['py', 'python'],
  ['rb', 'ruby'],
  ['cs', 'csharp'],
  ['rs', 'rust'],
  ['sh', 'bash'],
  ['md', 'plaintext'],
  ...['jsx', 'tsx', 'json', 'html', 'css', 'java', 'cpp', 'c', 'go', 'php', 'swift'].map(
    (same) => [same, same] as [string, string],
  ),
]);

/** Unknown or missing extensions fall back to TypeScript highlighting. */
const FALLBACK_GRAMMAR = 'typescript';

export const getLanguageFromExtension = (ext: string): string =>
  GRAMMAR_BY_EXTENSION.get(ext.toLowerCase()) ?? FALLBACK_GRAMMAR;

/** Picks the grammar from a path's last segment; dotfiles count as having no extension. */
export function getLanguageFromFilename(filePath: string): string {
  const base = filePath.slice(Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\')) + 1);
  const dot = base.lastIndexOf('.');

  return getLanguageFromExtension(dot > 0 ? base.slice(dot + 1) : '');
}
