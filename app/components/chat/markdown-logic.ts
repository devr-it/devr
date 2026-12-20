// @unocss-include
/*
 * Pure pieces of the chat Markdown renderer: how streaming text is cut into
 * blocks that can stop re-rendering, and how the custom elements the message
 * parser emits (quick actions, selected elements, code fences) are read.
 */

/* ----------------------------------------------------------- stable blocks */

export interface StreamBlocks {
  /** Finished blocks: they will not change as more tokens arrive. */
  settled: string[];

  /** The last block, still growing. */
  live: string;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const THINK_OPEN = /^\s*<think>/;
const THINK_CLOSE = /<\/think>/;

/**
 * Cut markdown into blocks at blank lines, never inside a code fence or a
 * `<think>` section, so each block still parses to the same thing on its own.
 * Every block but the last is settled. Joining the blocks with a blank line
 * gives back the input whenever it used single blank lines between blocks.
 */
export function splitStreamBlocks(content: string): StreamBlocks {
  const blocks: string[] = [];

  let current: string[] = [];
  let fence: { char: string; size: number } | null = null;
  let inThink = false;

  const flush = () => {
    if (current.length > 0) {
      blocks.push(current.join('\n'));
      current = [];
    }
  };

  for (const line of content.split('\n')) {
    const marker = FENCE.exec(line)?.[1];

    if (fence) {
      if (marker && marker[0] === fence.char && marker.length >= fence.size && line.trim() === marker) {
        fence = null;
      }

      current.push(line);
      continue;
    }

    if (marker) {
      fence = { char: marker[0], size: marker.length };
      current.push(line);
      continue;
    }

    if (inThink) {
      if (THINK_CLOSE.test(line)) {
        inThink = false;
      }

      current.push(line);
      continue;
    }

    if (THINK_OPEN.test(line) && !THINK_CLOSE.test(line)) {
      inThink = true;
      current.push(line);
      continue;
    }

    if (line.trim() === '') {
      flush();
      continue;
    }

    current.push(line);
  }

  flush();

  if (blocks.length <= 1) {
    return { settled: [], live: content };
  }

  return { settled: blocks.slice(0, -1), live: blocks[blocks.length - 1] };
}

/* ------------------------------------------------------------ code fences */

/** The language named by a `language-xyz` class on a fenced code block. */
export function codeLanguage(className: unknown): string {
  const classes = Array.isArray(className) ? className.join(' ') : String(className ?? '');
  return /(?:^|\s)language-([\w+#-]+)/.exec(classes)?.[1] ?? 'plaintext';
}

/* ---------------------------------------------------------- quick actions */

export type QuickActionKind = 'file' | 'message' | 'implement' | 'link';

export interface QuickAction {
  kind: QuickActionKind | null;
  message: string;
  path: string;
  href: string;
}

const KINDS: readonly QuickActionKind[] = ['file', 'message', 'implement', 'link'];

function pick(properties: Record<string, unknown>, camel: string, dashed: string): string {
  const value = properties[camel] ?? properties[dashed];
  return typeof value === 'string' ? value : '';
}

function hasClass(properties: Record<string, unknown>, name: string): boolean {
  const value = properties.className ?? properties.class;
  const list = Array.isArray(value) ? value.map(String) : String(value ?? '').split(/\s+/);

  return list.includes(name);
}

/** Whether a hast element is one of the parser's quick-action markers (container or button). */
export function isQuickAction(properties: Record<string, unknown> | undefined): boolean {
  if (!properties) {
    return false;
  }

  const flag = properties.dataDevrQuickAction ?? properties['data-devr-quick-action'];

  return flag === true || flag === 'true' || flag === '' || hasClass(properties, '__devrQuickAction__');
}

/** The action a quick-action button carries in its data attributes. */
export function readQuickAction(properties: Record<string, unknown>): QuickAction {
  const type = pick(properties, 'dataType', 'data-type');

  return {
    kind: (KINDS as readonly string[]).includes(type) ? (type as QuickActionKind) : null,
    message: pick(properties, 'dataMessage', 'data-message'),
    path: pick(properties, 'dataPath', 'data-path'),
    href: pick(properties, 'dataHref', 'data-href'),
  };
}

const ICONS: Record<QuickActionKind, string> = {
  file: 'i-ph:file',
  message: 'i-ph:chats',
  implement: 'i-ph:hammer',
  link: 'i-ph:link',
};

export function quickActionIcon(kind: QuickActionKind | null): string {
  return kind ? ICONS[kind] : 'i-ph:question';
}

/** The user message a quick action sends, tagged with the model and provider like typed messages are. */
export function quickActionText(model: string | undefined, providerName: string | undefined, message: string): string {
  return `[Model: ${model}]\n\n[Provider: ${providerName}]\n\n${message}`;
}

/* ------------------------------------------------------------------ links */

const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/**
 * A link target safe to open in a new tab, resolved against `base`, or null
 * for anything that could run script (javascript:, data:, …) or doesn't parse.
 */
export function safeLinkTarget(href: string, base: string): string | null {
  try {
    const url = new URL(href, base);
    return SAFE_PROTOCOLS.has(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Whether a link leaves the page (and so should open in a new tab). */
export function isExternalLink(href: string | undefined): boolean {
  return Boolean(href) && !href!.startsWith('#');
}

/* ------------------------------------------------------- selected element */

export interface SelectedElementSummary {
  tagName?: string;
  className?: string;
  displayText?: string;
}

/** Read the element a user picked in the preview from its `data-element` attribute (JSON, maybe URI-encoded). */
export function parseSelectedElement(raw: unknown): SelectedElementSummary | null {
  if (typeof raw !== 'string' || raw === '') {
    return null;
  }

  for (const decode of [(text: string) => text, decodeURIComponent]) {
    try {
      const value: unknown = JSON.parse(decode(raw));

      if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        const text = (key: string) => (typeof record[key] === 'string' ? (record[key] as string) : undefined);

        return { tagName: text('tagName'), className: text('className'), displayText: text('displayText') };
      }
    } catch {
      // Try the next decoding.
    }
  }

  return null;
}
