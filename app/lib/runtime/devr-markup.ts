/**
 * The small markup vocabulary shared by the streaming parsers: recognising
 * Devr tags at a position of a growing string, reading their attributes and
 * rendering the HTML the chat's Markdown renderer picks up.
 *
 * Every scanner answers one of three ways for a given position. `none` means
 * the text there is not the construct; `pending` means the input ends before
 * that can be decided, so the caller must wait for more text; anything else is
 * a complete match. Answers never depend on text that has not arrived yet, which
 * is what keeps the parsers' results independent of how a message is chunked.
 */

export const ARTIFACT_TAG = 'devrArtifact';
export const ACTION_TAG = 'devrAction';
export const QUICK_ACTIONS_TAG = 'devr-quick-actions';
export const QUICK_ACTION_TAG = 'devr-quick-action';

export const closingTag = (name: string) => `</${name}>`;

/**
 * How far a quick-actions block may run without its closing tag before it is
 * shown as plain text. Blocks are a few buttons; this only stops a forgotten
 * closing tag from hiding the rest of a message.
 */
export const QUICK_ACTIONS_MAX_LENGTH = 8000;

export type Attributes = ReadonlyMap<string, string>;

export type TagScan = { kind: 'none' } | { kind: 'pending' } | { kind: 'tag'; end: number; attributes: Attributes };

export type LiteralScan = 'none' | 'pending' | 'match';

const NONE = { kind: 'none' } as const;
const PENDING = { kind: 'pending' } as const;

/** Whether `literal` starts at `position`, cannot start there, or might once more text arrives. */
export function scanLiteral(input: string, position: number, literal: string): LiteralScan {
  const available = input.length - position;

  if (available >= literal.length) {
    return input.startsWith(literal, position) ? 'match' : 'none';
  }

  return literal.startsWith(input.slice(position)) ? 'pending' : 'none';
}

/**
 * Reads an opening tag `<name ...>` at `position`. The name must be followed by
 * whitespace or `>`, so `<devrArtifacts>` is not a `devrArtifact` tag. A `>`
 * inside a quoted attribute value does not end the tag.
 */
export function scanOpenTag(input: string, position: number, name: string): TagScan {
  const head = `<${name}`;
  const prefix = scanLiteral(input, position, head);

  if (prefix !== 'match') {
    return prefix === 'pending' ? PENDING : NONE;
  }

  const bodyStart = position + head.length;

  if (bodyStart === input.length) {
    return PENDING;
  }

  const boundary = input[bodyStart];

  if (boundary !== '>' && !isWhitespace(boundary)) {
    return NONE;
  }

  let quote: string | undefined;
  let afterEquals = false;

  for (let index = bodyStart; index < input.length; index++) {
    const char = input[index];

    if (quote) {
      if (char === quote) {
        quote = undefined;
      }

      continue;
    }

    if (char === '>') {
      return { kind: 'tag', end: index + 1, attributes: parseAttributes(input.slice(bodyStart, index)) };
    }

    if ((char === '"' || char === "'") && afterEquals) {
      quote = char;
    }

    if (char === '=') {
      afterEquals = true;
    } else if (!isWhitespace(char)) {
      afterEquals = false;
    }
  }

  return PENDING;
}

/**
 * Attribute names are matched without regard to case (`filepath` and
 * `filePath` are the same attribute). Values may be double-quoted,
 * single-quoted or bare.
 */
export function parseAttributes(source: string): Attributes {
  const attributes = new Map<string, string>();
  const pattern = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

  for (const [, name, doubleQuoted, singleQuoted, bare] of source.matchAll(pattern)) {
    const key = name.toLowerCase();

    if (!attributes.has(key)) {
      attributes.set(key, doubleQuoted ?? singleQuoted ?? bare ?? '');
    }
  }

  return attributes;
}

export function attribute(attributes: Attributes, name: string): string | undefined {
  return attributes.get(name.toLowerCase());
}

export function isWhitespace(char: string): boolean {
  return char === ' ' || char === '\n' || char === '\t' || char === '\r' || char === '\f';
}

/**
 * Length of the longest proper prefix of `literal` that `input` ends with, so a
 * closing tag that is still arriving can be held back.
 */
export function partialSuffixLength(input: string, literal: string): number {
  for (let length = Math.min(input.length, literal.length - 1); length > 0; length--) {
    if (input.endsWith(literal.slice(0, length))) {
      return length;
    }
  }

  return 0;
}

/* ------------------------------------------------------------- rendering */

function dashCase(name: string): string {
  return name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
}

function dataAttributes(values: Record<string, string>): string[] {
  return Object.entries(values).map(([key, value]) => `data-${dashCase(key)}=${JSON.stringify(value)}`);
}

/** The placeholder the Markdown renderer swaps for the artifact card. */
export function artifactPlaceholder(props: { messageId: string; artifactId?: string }): string {
  const values: Record<string, string> = {};

  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) {
      values[key] = value;
    }
  }

  return `<div ${['class="__devrArtifact__"', ...dataAttributes(values)].join(' ')}></div>`;
}

const QUICK_ACTION_MARKER = 'class="__devrQuickAction__" data-devr-quick-action="true"';

/** Turns the inside of a `<devr-quick-actions>` block into a row of buttons. */
export function renderQuickActions(block: string): string {
  const close = closingTag(QUICK_ACTION_TAG);
  const buttons: string[] = [];

  for (let cursor = block.indexOf('<'); cursor !== -1; cursor = block.indexOf('<', cursor + 1)) {
    const open = scanOpenTag(block, cursor, QUICK_ACTION_TAG);

    if (open.kind !== 'tag') {
      continue;
    }

    const labelEnd = block.indexOf(close, open.end);

    if (labelEnd === -1) {
      break;
    }

    const read = (name: string) => attribute(open.attributes, name) ?? '';

    const data = dataAttributes({
      type: read('type'),
      message: read('message'),
      path: read('path'),
      href: read('href'),
    });

    buttons.push(`<button ${[QUICK_ACTION_MARKER, ...data].join(' ')}>${block.slice(open.end, labelEnd)}</button>`);
    cursor = labelEnd + close.length - 1;
  }

  return `<div ${QUICK_ACTION_MARKER}>${buttons.join('')}</div>`;
}

/* ------------------------------------------------------------- writing */

/** Keeps generated content from closing the tags that carry it. */
export function escapeActionBody(content: string): string {
  return content.replace(/<\/(devrAction|devrArtifact)\b/gi, '&lt;/$1');
}

export function fileArtifactMarkup(filePath: string, content: string): string {
  const title = filePath.split('/').pop() || 'File';

  return (
    `<${ARTIFACT_TAG} title="${title}" type="bundled">` +
    `<${ACTION_TAG} type="file" filePath="${filePath}">\n${escapeActionBody(content)}\n</${ACTION_TAG}>` +
    `</${ARTIFACT_TAG}>`
  );
}

export function shellArtifactMarkup(commands: string): string {
  return (
    `<${ARTIFACT_TAG} title="Shell Command" type="shell">` +
    `<${ACTION_TAG} type="shell">\n${escapeActionBody(commands)}\n</${ACTION_TAG}>` +
    `</${ARTIFACT_TAG}>`
  );
}
