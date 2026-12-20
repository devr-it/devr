/*
 * A small JSX reader for the visual editor. It does not build a syntax tree:
 * starting from the exact position the dev build stamped on an element
 * (data-devr-loc="file:line:col"), it finds that element's opening tag,
 * attributes, children and closing tag, skipping strings, comments and
 * {expressions} on the way. Edits then replace only those ranges, so the rest
 * of the file keeps its formatting byte for byte.
 */

export interface SourceLoc {
  file: string;
  line: number;

  /** 1-based column of the "<" that opens the element. */
  col: number;
}

export interface JsxAttribute {
  name: string;

  /** Start of the attribute name. */
  start: number;

  /** End of the whole attribute (after its value). */
  end: number;

  /** The value: a quoted string, an {expression}, or none (a bare boolean attribute). */
  value:
    | { kind: 'string'; start: number; end: number; quote: string; text: string }
    | { kind: 'expression'; start: number; end: number; code: string }
    | null;
}

export interface JsxElement {
  /** Index of "<". */
  start: number;

  /** Tag name as written ("" for a fragment). */
  name: string;

  /** End of the tag name. */
  nameEnd: number;

  /** Index just after the ">" (or "/>") that closes the opening tag. */
  openEnd: number;
  selfClosing: boolean;
  attributes: JsxAttribute[];

  /** Children range (empty for a self-closing element). */
  childrenStart: number;
  childrenEnd: number;

  /** Index just after the closing tag. */
  end: number;
}

/** "src/App.tsx:12:5" → { file, line, col }. The file part may itself contain ":". */
export function parseLoc(value: string | null | undefined): SourceLoc | null {
  if (!value) {
    return null;
  }

  const match = /^(.+):(\d+):(\d+)$/.exec(value.trim());

  if (!match) {
    return null;
  }

  const line = Number(match[2]);
  const col = Number(match[3]);

  if (!line || !col) {
    return null;
  }

  return { file: match[1], line, col };
}

/** Offset of a 1-based line and column, or -1 when out of range. */
export function offsetAt(content: string, line: number, col: number): number {
  let offset = 0;

  for (let current = 1; current < line; current++) {
    const next = content.indexOf('\n', offset);

    if (next === -1) {
      return -1;
    }

    offset = next + 1;
  }

  const lineEnd = content.indexOf('\n', offset);
  const position = offset + col - 1;

  if (position > (lineEnd === -1 ? content.length : lineEnd)) {
    return -1;
  }

  return position;
}

/** 1-based line of an offset. */
export function lineAt(content: string, offset: number): number {
  let line = 1;

  for (let index = 0; index < offset && index < content.length; index++) {
    if (content.charCodeAt(index) === 10) {
      line++;
    }
  }

  return line;
}

const NAME_CHAR = /[\w$.:-]/;

/** Index after a quoted string starting at `start` (quote char at start). Template literals skip ${…}. */
function skipString(content: string, start: number): number {
  const quote = content[start];

  for (let index = start + 1; index < content.length; index++) {
    const char = content[index];

    if (char === '\\') {
      index++;
    } else if (char === quote) {
      return index + 1;
    } else if (quote === '`' && char === '$' && content[index + 1] === '{') {
      index = skipExpression(content, index + 1) - 1;
    } else if (quote !== '`' && char === '\n') {
      return index;
    }
  }

  return content.length;
}

/** True when a "<" at `index` (inside code) starts JSX rather than a comparison. */
function startsJsx(content: string, index: number): boolean {
  const next = content[index + 1];

  if (!next || !(next === '>' || /[A-Za-z]/.test(next))) {
    return false;
  }

  let before = index - 1;

  while (before >= 0 && /\s/.test(content[before])) {
    before--;
  }

  if (before < 0) {
    return true;
  }

  const char = content[before];

  if ('(,=:?&|{[!;>'.includes(char)) {
    return true;
  }

  return /\breturn$/.test(content.slice(Math.max(0, before - 6), before + 1));
}

/** Index after the {expression} whose "{" is at `start`. */
export function skipExpression(content: string, start: number): number {
  let depth = 0;

  for (let index = start; index < content.length; index++) {
    const char = content[index];

    if (char === '"' || char === "'" || char === '`') {
      index = skipString(content, index) - 1;
    } else if (char === '/' && content[index + 1] === '/') {
      const end = content.indexOf('\n', index);
      index = end === -1 ? content.length : end;
    } else if (char === '/' && content[index + 1] === '*') {
      const end = content.indexOf('*/', index + 2);
      index = end === -1 ? content.length : end + 1;
    } else if (char === '<' && startsJsx(content, index)) {
      const element = readElement(content, index);
      index = element ? element.end - 1 : index;
    } else if (char === '{') {
      depth++;
    } else if (char === '}') {
      depth--;

      if (depth === 0) {
        return index + 1;
      }
    }
  }

  return content.length;
}

function readAttributes(
  content: string,
  from: number,
): { attributes: JsxAttribute[]; openEnd: number; selfClosing: boolean } | null {
  const attributes: JsxAttribute[] = [];

  let index = from;

  while (index < content.length) {
    const char = content[index];

    if (/\s/.test(char)) {
      index++;
    } else if (char === '>') {
      return { attributes, openEnd: index + 1, selfClosing: false };
    } else if (char === '/' && content[index + 1] === '>') {
      return { attributes, openEnd: index + 2, selfClosing: true };
    } else if (char === '/' && (content[index + 1] === '/' || content[index + 1] === '*')) {
      const end = content[index + 1] === '/' ? content.indexOf('\n', index) : content.indexOf('*/', index) + 1;
      index = end <= 0 ? content.length : end + 1;
    } else if (char === '{') {
      // A spread: {...props}
      index = skipExpression(content, index);
    } else if (NAME_CHAR.test(char)) {
      const start = index;

      while (index < content.length && NAME_CHAR.test(content[index])) {
        index++;
      }

      const name = content.slice(start, index);

      let cursor = index;

      while (/\s/.test(content[cursor] ?? '')) {
        cursor++;
      }

      if (content[cursor] !== '=') {
        attributes.push({ name, start, end: index, value: null });
        continue;
      }

      cursor++;

      while (/\s/.test(content[cursor] ?? '')) {
        cursor++;
      }

      const valueChar = content[cursor];

      if (valueChar === '"' || valueChar === "'") {
        const end = skipString(content, cursor);
        attributes.push({
          name,
          start,
          end,
          value: { kind: 'string', start: cursor, end, quote: valueChar, text: content.slice(cursor + 1, end - 1) },
        });
        index = end;
      } else if (valueChar === '{') {
        const end = skipExpression(content, cursor);
        attributes.push({
          name,
          start,
          end,
          value: { kind: 'expression', start: cursor, end, code: content.slice(cursor + 1, end - 1) },
        });
        index = end;
      } else {
        return null;
      }
    } else {
      return null;
    }
  }

  return null;
}

/** Reads the element whose "<" is at `start`, including its children and closing tag. */
export function readElement(content: string, start: number): JsxElement | null {
  if (content[start] !== '<') {
    return null;
  }

  let nameEnd = start + 1;

  while (nameEnd < content.length && NAME_CHAR.test(content[nameEnd])) {
    nameEnd++;
  }

  const name = content.slice(start + 1, nameEnd);

  let attributesStart = nameEnd;

  // TypeScript type arguments on a component: <Select<Option> …>
  if (name && content[nameEnd] === '<') {
    let depth = 0;

    for (let index = nameEnd; index < content.length; index++) {
      if (content[index] === '<') {
        depth++;
      } else if (content[index] === '>') {
        depth--;

        if (depth === 0) {
          attributesStart = index + 1;
          break;
        }
      }
    }
  }

  const opening = readAttributes(content, attributesStart);

  if (!opening) {
    return null;
  }

  const base = { start, name, nameEnd, attributes: opening.attributes, openEnd: opening.openEnd };

  if (opening.selfClosing) {
    return {
      ...base,
      selfClosing: true,
      childrenStart: opening.openEnd,
      childrenEnd: opening.openEnd,
      end: opening.openEnd,
    };
  }

  let index = opening.openEnd;

  while (index < content.length) {
    const char = content[index];

    if (char === '{') {
      index = skipExpression(content, index);
    } else if (char === '<' && content[index + 1] === '/') {
      const close = content.indexOf('>', index);

      if (close === -1) {
        return null;
      }

      const closingName = content.slice(index + 2, close).trim();

      if (closingName !== name) {
        return null;
      }

      return { ...base, selfClosing: false, childrenStart: opening.openEnd, childrenEnd: index, end: close + 1 };
    } else if (char === '<') {
      const child = readElement(content, index);

      if (!child) {
        return null;
      }

      index = child.end;
    } else {
      index++;
    }
  }

  return null;
}

/** The element stamped at a location, checked against the tag name the preview reported. */
export function elementAtLoc(content: string, loc: SourceLoc, tagName?: string): JsxElement | null {
  const offset = offsetAt(content, loc.line, loc.col);

  if (offset < 0 || content[offset] !== '<') {
    return null;
  }

  const element = readElement(content, offset);

  if (!element) {
    return null;
  }

  if (tagName && element.name.toLowerCase() !== tagName.toLowerCase()) {
    return null;
  }

  return element;
}

export function findAttribute(element: JsxElement, ...names: string[]) {
  return element.attributes.find((attribute) => names.includes(attribute.name));
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

function decodeEntities(text: string) {
  return text.replace(/&(#?\w+);/g, (whole, name: string) => {
    if (ENTITIES[name]) {
      return ENTITIES[name];
    }

    if (/^#x[\da-f]+$/i.test(name)) {
      return String.fromCodePoint(parseInt(name.slice(2), 16));
    }

    if (/^#\d+$/.test(name)) {
      return String.fromCodePoint(Number(name.slice(1)));
    }

    return whole;
  });
}

/** How text renders: whitespace runs collapse, as in the browser. */
export function normalizeText(text: string) {
  return text.replace(/[\s ]+/g, ' ').trim();
}

export type ChildrenText =
  | { kind: 'text'; start: number; end: number; text: string }
  | { kind: 'empty' }
  | { kind: 'expression' }
  | { kind: 'elements' };

/** What the element's children are in the source: plain text (editable in place) or something computed. */
export function childrenText(content: string, element: JsxElement): ChildrenText {
  if (element.selfClosing) {
    return { kind: 'empty' };
  }

  const children = content.slice(element.childrenStart, element.childrenEnd);

  if (!children.trim()) {
    return { kind: 'empty' };
  }

  // {' '} and {"text"} literals alone are fine; anything else in braces is computed.
  const literal = /^\s*\{\s*(["'])((?:(?!\1)[^\\]|\\.)*)\1\s*\}\s*$/.exec(children);

  if (literal) {
    const start = element.childrenStart + children.indexOf('{');
    const end = element.childrenStart + children.lastIndexOf('}') + 1;

    return { kind: 'text', start, end, text: literal[2].replace(/\\(.)/g, '$1') };
  }

  if (children.includes('<')) {
    return { kind: 'elements' };
  }

  if (children.includes('{')) {
    return { kind: 'expression' };
  }

  const leading = children.length - children.trimStart().length;
  const trailing = children.length - children.trimEnd().length;

  return {
    kind: 'text',
    start: element.childrenStart + leading,
    end: element.childrenEnd - trailing,
    text: decodeEntities(children.trim()),
  };
}

/** New text written as JSX: plain when safe, otherwise a {"string"} literal. */
export function encodeJsxText(text: string) {
  const clean = text.replace(/\r\n?/g, '\n');

  if (/[{}<>]/.test(clean) || /&#?\w+;/.test(clean) || /^\s|\s$/.test(clean) || clean.includes('\n')) {
    return `{${JSON.stringify(clean)}}`;
  }

  return clean;
}
