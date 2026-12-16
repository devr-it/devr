/*
 * The HTML a chat code block shows before (or instead of) syntax
 * highlighting. Kept apart from the component so it can be tested without
 * a DOM or the highlighter.
 */

/** Languages shown as plain text: there is nothing to highlight. */
export const PLAIN_LANGUAGES = ['ansi', 'plaintext', 'plain', 'text', 'txt'] as const;

export type PlainLanguage = (typeof PLAIN_LANGUAGES)[number];

export function isPlainLanguage(language: string): language is PlainLanguage {
  return (PLAIN_LANGUAGES as readonly string[]).includes(language);
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** The code with every character that means something in HTML written as an entity. */
export function escapeCodeHtml(code: string): string {
  return code.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

/*
 * While a reply streams, the code changes with every token; highlighting it
 * each time costs more than everything else on screen. Until the stream ends
 * the block is drawn in the highlighter's colours without tokens.
 */
const STREAMING_STYLE = [
  'background-color:var(--shiki-bg,#1e1e1e)',
  'color:var(--shiki-fg,#d4d4d4)',
  'padding:1em',
  'border-radius:0.5em',
  'overflow-x:auto',
].join(';');

/** The block for code that is still streaming in. */
export function streamingCodeHtml(code: string): string {
  return `<pre class="shiki" style="${STREAMING_STYLE}"><code>${escapeCodeHtml(code)}</code></pre>`;
}

/** The block for a language that is never highlighted. */
export function plainCodeHtml(code: string): string {
  return `<pre><code>${escapeCodeHtml(code)}</code></pre>`;
}
