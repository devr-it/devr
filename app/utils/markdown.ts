import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema, type Options as SanitizeSchema } from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import type { PluggableList, Plugin } from 'unified';
import type { Node, Parent } from 'unist';
import { SKIP, visit } from 'unist-util-visit';

/*
 * The Markdown pipeline for chat messages: which HTML elements a reply may
 * use, how model "thinking" blocks are shown, and the sanitising that keeps
 * raw HTML in a reply from running script in the Studio.
 */

const ARTIFACT_MARKER = '__devrArtifact__';
const THOUGHT_CLASS = '__devrThought__';

/**
 * Lets the renderer see the first artifact when the model wrapped it in a
 * code fence: the fence lines directly around it are blanked out.
 */
export function stripCodeFenceFromArtifact(markdown: string): string {
  const rows = markdown.split(/\n/);
  const at = rows.findIndex((row) => row.includes(ARTIFACT_MARKER));

  if (at === -1) {
    return markdown;
  }

  const opening = rows[at - 1]?.trim();
  const closing = rows[at + 1]?.trim();

  if (opening !== undefined && /^```\w*$/.test(opening)) {
    rows[at - 1] = '';
  }

  if (closing === '```') {
    rows[at + 1] = '';
  }

  return rows.join('\n');
}

/** The only HTML elements a reply may produce (the prompts list them for the model too). */
export const allowedHTMLElements = [
  'a',
  'b',
  'button',
  'blockquote',
  'br',
  'code',
  'dd',
  'del',
  'details',
  'div',
  'dl',
  'dt',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'ins',
  'kbd',
  'li',
  'ol',
  'p',
  'pre',
  'q',
  'rp',
  'rt',
  'ruby',
  's',
  'samp',
  'source',
  'span',
  'strike',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
  'var',
  'think',
  'header',
];

const ALLOWED = new Set(allowedHTMLElements);

/* The few node shapes the plugins below touch. */
type HtmlNode = Node & { type: 'html'; value: string };
type ElementNode = Node & { type: 'element'; tagName: string; children: Node[] };

/*
 * Raw HTML may keep the default safe attributes, plus data-* and a few known
 * Studio class names on the elements the chat renders specially. Event
 * handlers, style and javascript: links are never allowed (the default
 * schema's protocol list covers href and src).
 */
const baseAttributes = defaultSchema.attributes ?? {};

const sanitizeSchema: SanitizeSchema = {
  ...defaultSchema,
  tagNames: [...ALLOWED],
  attributes: {
    ...baseAttributes,
    div: [
      ...(baseAttributes.div ?? []),
      'data*',
      ['className', ARTIFACT_MARKER, THOUGHT_CLASS, '__devrQuickAction', '__devrSelectedElement__'],
    ],
    button: [
      ...(baseAttributes.button ?? []),
      'data*',
      'type',
      'disabled',
      'name',
      'value',
      ['className', ARTIFACT_MARKER, THOUGHT_CLASS, '__devrQuickAction'],
    ],
  },

  // Drop these with everything inside them, rather than showing their source as text.
  strip: ['script', 'style'],
};

/** Shows a `<think>` block as a thought panel: the tags become a classed div. */
const remarkThoughts: Plugin<[], Parent> = () => (tree) => {
  visit(tree, 'html', (node: HtmlNode) => {
    if (node.value.startsWith('<think>')) {
      node.value = `<div class="${THOUGHT_CLASS}">${node.value.slice('<think>'.length)}`;
    } else if (node.value.startsWith('</think>')) {
      node.value = `</div>${node.value.slice('</think>'.length)}`;
    }
  });
};

const KEPT_IN_LIMITED_MODE = new Set(['paragraph', 'text', 'inlineCode', 'code', 'strong', 'emphasis']);

/**
 * Limited Markdown keeps paragraphs, emphasis and code; anything else
 * (headings, lists, links, tables...) is shown as the source text it came from.
 */
const remarkLimited: Plugin<[], Parent> = () => (tree, file) => {
  const source = String(file);

  visit(tree, (node: Node, index: number | undefined, parent: Parent | undefined) => {
    if (!parent || index === undefined || KEPT_IN_LIMITED_MODE.has(node.type) || !node.position) {
      return undefined;
    }

    const text = source.slice(node.position.start.offset, node.position.end.offset);
    parent.children[index] = { type: 'text', value: node.type === 'heading' ? `\n${text}` : text } as Node;

    // Skip the replacement text and carry on with its next sibling.
    return [SKIP, index];
  });
};

/**
 * Elements outside the allowlist are replaced by their children (react-markdown
 * no longer filters elements itself). The children are visited next, so a
 * disallowed element nested inside another is unwrapped too.
 */
const rehypeAllowlist: Plugin<[], Parent> = () => (tree) => {
  visit(tree, 'element', (node: ElementNode, index: number | undefined, parent: Parent | undefined) => {
    if (!parent || index === undefined || ALLOWED.has(node.tagName)) {
      return undefined;
    }

    const { children } = node;
    parent.children.splice(index, 1, ...children);

    return index;
  });
};

/** Markdown-side plugins; `limited` shows anything beyond basic text formatting as plain source. */
export function remarkPlugins(limited: boolean): PluggableList {
  return limited ? [remarkThoughts, remarkLimited, remarkGfm] : [remarkThoughts, remarkGfm];
}

/** HTML-side plugins; raw HTML in a reply is parsed (then sanitised) only when `allowHtml` is set. */
export function rehypePlugins(allowHtml: boolean): PluggableList {
  return allowHtml ? [rehypeAllowlist, rehypeRaw, [rehypeSanitize, sanitizeSchema]] : [rehypeAllowlist];
}
