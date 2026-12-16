import DOMPurify, { type Config } from 'dompurify';

/*
 * HTML that reaches the page from model output or highlighted code passes through
 * here. Without a DOM (server rendering, some workers) DOMPurify cannot run, so the
 * text is escaped instead and shows up as plain characters.
 */

const words = (list: string) => list.split(' ');

/** Never allowed, whatever the allow-list says. */
const BLOCKED_TAGS = words('embed iframe math object script style svg');

const RICH_TEXT: Config = {
  ALLOWED_TAGS: words('a b blockquote br code del div em i li mark ol p pre span strong table tbody td th thead tr ul'),
  ALLOWED_ATTR: words('class href rel style target title'),
  ALLOW_DATA_ATTR: false,
  FORBID_TAGS: BLOCKED_TAGS,
  FORBID_ATTR: ['srcdoc'],
};

const HIGHLIGHTED_CODE: Config = {
  ALLOWED_TAGS: words('code pre span'),
  ALLOWED_ATTR: words('class style'),
  ALLOW_DATA_ATTR: false,
  FORBID_TAGS: BLOCKED_TAGS,
};

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

const escapeAll = (text: string) => text.replace(/[&<>"']/g, (char) => ENTITIES[char]);

function clean(dirty: string, config: Config): string {
  return DOMPurify.isSupported ? String(DOMPurify.sanitize(dirty, config)) : escapeAll(dirty);
}

/** Formatted text (links, lists, tables) with everything active stripped. */
export function sanitizeHtml(dirty: string): string {
  return clean(dirty, RICH_TEXT);
}

/** Syntax-highlighter output: only pre/code/span with classes and inline styles survive. */
export function sanitizeCodeHtml(dirty: string): string {
  return clean(dirty, HIGHLIGHTED_CODE);
}
