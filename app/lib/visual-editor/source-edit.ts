/*
 * Visual edits applied straight to source, without the AI. The preview tells
 * us where an element was written (data-devr-loc, stamped by the dev
 * build) and, when it is rendered by a component, where that component was
 * used (data-devr-use). An edit replaces just the text, the class tokens
 * or the attribute at that spot. When the code does not say it plainly (text
 * from data or props, a class that depends on state) nothing is written and
 * the caller offers the AI, with the exact location.
 */

import {
  childrenText,
  elementAtLoc,
  encodeJsxText,
  findAttribute,
  lineAt,
  normalizeText,
  parseLoc,
  skipExpression,
  type JsxElement,
  type SourceLoc,
} from './jsx-source';
import { groupOf, hasGroup, setGroupToken, type TokenGroup } from './tailwind';

export interface EditTarget {
  /** data-devr-loc: where the element itself is written. */
  loc?: string | null;

  /** data-devr-use: where the component that rendered it is used. */
  use?: string | null;
  tagName: string;
}

export type EditRequest =
  | { kind: 'text'; previous: string; next: string }
  | { kind: 'class'; group: TokenGroup; token: string | null }
  | { kind: 'attr'; name: string; value: string };

export type EditPlan =
  | { ok: true; path: string; before: string; after: string; line: number; changed: boolean }
  | { ok: false; reason: string; where?: string };

/** The project file a stamped path refers to (paths are relative to where the dev server runs). */
export function resolveFile(files: Record<string, string>, file: string): string | null {
  const clean = file.replace(/\\/g, '/').replace(/^\.?\//, '');
  const matches = Object.keys(files).filter((path) => path === clean || path.endsWith(`/${clean}`));

  if (matches.length === 0) {
    return null;
  }

  return matches.sort((a, b) => a.length - b.length)[0];
}

/** "src/App.tsx, line 12": a location people and the AI can both read. */
export function describeLoc(value: string | null | undefined): string | undefined {
  const loc = parseLoc(value);
  return loc ? `${loc.file}, line ${loc.line}` : undefined;
}

interface Site {
  loc: SourceLoc;
  path: string;
  content: string;
  element: JsxElement;
}

type SiteResult = Site | { error: string; where?: string };

function site(files: Record<string, string>, value: string | null | undefined, tagName?: string): SiteResult | null {
  const loc = parseLoc(value);

  if (!loc) {
    return null;
  }

  const where = `${loc.file}, line ${loc.line}`;
  const path = resolveFile(files, loc.file);

  if (!path) {
    return { error: `${loc.file} is not in the project files.`, where };
  }

  const content = files[path];
  const element = elementAtLoc(content, loc, tagName);

  if (!element) {
    return { error: 'The preview is still catching up with the code. Try again in a moment.', where };
  }

  return { loc, path, content, element };
}

function sites(files: Record<string, string>, target: EditTarget, order: Array<'loc' | 'use'>): SiteResult[] {
  return order
    .map((kind) => (kind === 'loc' ? site(files, target.loc, target.tagName) : site(files, target.use)))
    .filter((found): found is SiteResult => found !== null);
}

function isSite(found: SiteResult): found is Site {
  return 'element' in found;
}

function done(found: Site, after: string): EditPlan {
  return {
    ok: true,
    path: found.path,
    before: found.content,
    after,
    line: found.loc.line,
    changed: after !== found.content,
  };
}

function where(found: Site) {
  return `${found.loc.file}, line ${found.loc.line}`;
}

function splice(content: string, start: number, end: number, text: string) {
  return `${content.slice(0, start)}${text}${content.slice(end)}`;
}

const NO_MAPPING = {
  ok: false as const,
  reason: 'This part of the app has no link to its code yet (it was built before visual editing, or by a library).',
};

/* ---------- Text ---------- */

function planText(files: Record<string, string>, target: EditTarget, previous: string, next: string): EditPlan {
  const found = sites(files, target, ['use', 'loc']);

  if (!found.length) {
    return NO_MAPPING;
  }

  if (!normalizeText(next)) {
    return {
      ok: false,
      reason: 'Text cannot be empty. To remove this element, ask AI.',
      where: describeLoc(target.loc),
    };
  }

  let reason = '';
  let at: string | undefined;

  for (const candidate of found) {
    if (!isSite(candidate)) {
      reason ||= candidate.error;
      at ??= candidate.where;
      continue;
    }

    at ??= where(candidate);

    const text = childrenText(candidate.content, candidate.element);

    if (text.kind === 'text') {
      if (normalizeText(text.text) === normalizeText(previous)) {
        return done(candidate, splice(candidate.content, text.start, text.end, encodeJsxText(normalizeText(next))));
      }

      reason ||= 'The text on screen is not written here as is (it may be translated or formatted).';
    } else if (text.kind === 'expression') {
      reason ||= 'This text comes from data or a variable, not from fixed text.';
    } else if (text.kind === 'elements') {
      reason ||= 'This text is mixed with other elements.';
    } else {
      reason ||= 'This text is passed in from somewhere else.';
    }
  }

  return { ok: false, reason: reason || NO_MAPPING.reason, where: at };
}

/* ---------- Classes ---------- */

interface Segment {
  start: number;
  end: number;
  text: string;
}

/** String pieces of a class expression: 'a', "b", and the fixed parts of `c ${x} d`. */
function stringSegments(code: string): Segment[] {
  const segments: Segment[] = [];

  for (let index = 0; index < code.length; index++) {
    const char = code[index];

    if (char === '"' || char === "'") {
      let end = index + 1;

      while (end < code.length && code[end] !== char) {
        end += code[end] === '\\' ? 2 : 1;
      }

      segments.push({ start: index + 1, end, text: code.slice(index + 1, end) });
      index = end;
    } else if (char === '`') {
      let start = index + 1;
      let cursor = start;

      while (cursor < code.length && code[cursor] !== '`') {
        if (code[cursor] === '\\') {
          cursor += 2;
        } else if (code[cursor] === '$' && code[cursor + 1] === '{') {
          segments.push({ start, end: cursor, text: code.slice(start, cursor) });
          cursor = skipExpression(code, cursor + 1);
          start = cursor;
        } else {
          cursor++;
        }
      }

      segments.push({ start, end: cursor, text: code.slice(start, cursor) });
      index = cursor;
    } else if (char === '/' && code[index + 1] === '/') {
      const end = code.indexOf('\n', index);
      index = end === -1 ? code.length : end;
    }
  }

  return segments;
}

const LAYOUT_WORDS = new Set([
  'flex',
  'grid',
  'block',
  'inline',
  'hidden',
  'relative',
  'absolute',
  'fixed',
  'sticky',
  'container',
  'underline',
  'italic',
  'truncate',
  'border',
  'shadow',
  'rounded',
  'uppercase',
]);

function looksLikeClasses(text: string) {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .some(
      (token) => groupOf(token) !== null || LAYOUT_WORDS.has(token) || /^[a-z]+:?[a-z]*-[\w./[\]#%-]+$/.test(token),
    );
}

/** Edits the class tokens of a className expression such as cn('a b', active && 'c'). */
function editClassExpression(code: string, group: TokenGroup, token: string | null): string | 'ambiguous' | 'none' {
  const segments = stringSegments(code);
  const withGroup = segments.filter((segment) => hasGroup(segment.text, group));

  if (withGroup.length > 1) {
    return 'ambiguous';
  }

  const segment = withGroup[0] ?? (token ? segments.find((candidate) => looksLikeClasses(candidate.text)) : undefined);

  if (!segment) {
    return token ? 'none' : code;
  }

  return splice(code, segment.start, segment.end, setGroupToken(segment.text, group, token));
}

function classSite(candidate: Site, group: TokenGroup, token: string | null): string | { error: string } {
  const { content, element } = candidate;
  const attribute = findAttribute(element, 'className', 'class');

  if (!attribute) {
    if (!token) {
      return content;
    }

    return splice(content, element.nameEnd, element.nameEnd, ` className="${token}"`);
  }

  const value = attribute.value;

  if (!value) {
    return { error: 'The class on this element is written in a way that cannot be edited here.' };
  }

  if (value.kind === 'string') {
    return splice(content, value.start + 1, value.end - 1, setGroupToken(value.text, group, token));
  }

  const edited = editClassExpression(value.code, group, token);

  if (edited === 'ambiguous') {
    return { error: 'This style changes with the state of the app (for example when something is active).' };
  }

  if (edited === 'none') {
    return { error: 'The classes on this element are built in code.' };
  }

  return splice(content, value.start + 1, value.end - 1, edited);
}

function siteHasGroup(candidate: SiteResult, group: TokenGroup) {
  if (!isSite(candidate)) {
    return false;
  }

  const value = findAttribute(candidate.element, 'className', 'class')?.value;

  if (!value) {
    return false;
  }

  return value.kind === 'string'
    ? hasGroup(value.text, group)
    : stringSegments(value.code).some((segment) => hasGroup(segment.text, group));
}

function planClass(
  files: Record<string, string>,
  target: EditTarget,
  group: TokenGroup,
  token: string | null,
): EditPlan {
  /*
   * The token is swapped where it is written. A new one goes on the component
   * instance when the element comes from a component (like a Figma instance),
   * else on the element itself.
   */
  const all = sites(files, target, ['use', 'loc']);

  const found = [
    ...all.filter((candidate) => siteHasGroup(candidate, group)),
    ...all.filter((candidate) => !siteHasGroup(candidate, group)),
  ];

  if (!found.length) {
    return NO_MAPPING;
  }

  if (!token && !found.some((candidate) => siteHasGroup(candidate, group))) {
    const first = found.find(isSite);
    return first ? done(first, first.content) : { ok: false, reason: (found[0] as { error: string }).error };
  }

  let reason = '';
  let at: string | undefined;

  for (const candidate of found) {
    if (!isSite(candidate)) {
      reason ||= candidate.error;
      at ??= candidate.where;
      continue;
    }

    at ??= where(candidate);

    const result = classSite(candidate, group, token);

    if (typeof result === 'string') {
      return done(candidate, result);
    }

    reason ||= result.error;
  }

  return { ok: false, reason, where: at };
}

/* ---------- Attributes ---------- */

const SAFE_ATTRIBUTE = /^[^"<>{}\n]{0,500}$/;

function planAttribute(files: Record<string, string>, target: EditTarget, name: string, value: string): EditPlan {
  const found = sites(files, target, ['use', 'loc']);

  if (!found.length) {
    return NO_MAPPING;
  }

  if (!SAFE_ATTRIBUTE.test(value)) {
    return { ok: false, reason: 'This value cannot be written into the code safely.' };
  }

  let reason = '';
  let at: string | undefined;

  for (const candidate of found) {
    if (!isSite(candidate)) {
      reason ||= candidate.error;
      at ??= candidate.where;
      continue;
    }

    at ??= where(candidate);

    const attribute = findAttribute(candidate.element, name);

    if (!attribute) {
      // Only add an attribute to the element itself, not to a component that may not accept it.
      if (/^[a-z]/.test(candidate.element.name)) {
        return done(
          candidate,
          splice(candidate.content, candidate.element.nameEnd, candidate.element.nameEnd, ` ${name}="${value}"`),
        );
      }

      continue;
    }

    const current = attribute.value;

    if (current?.kind === 'string') {
      return done(candidate, splice(candidate.content, current.start + 1, current.end - 1, value));
    }

    const literal = current && /^\s*(["'`])([^"'`$]*)\1\s*$/.exec(current.code);

    if (current && literal) {
      return done(candidate, splice(candidate.content, current.start, current.end, `"${value}"`));
    }

    reason ||= `The ${name === 'src' ? 'image' : name} comes from code (an import or a variable).`;
  }

  return { ok: false, reason: reason || NO_MAPPING.reason, where: at };
}

/** Plans one visual edit against the project files. Nothing is written here. */
export function planEdit(files: Record<string, string>, target: EditTarget, request: EditRequest): EditPlan {
  switch (request.kind) {
    case 'text':
      return planText(files, target, request.previous, request.next);
    case 'class':
      return planClass(files, target, request.group, request.token);
    case 'attr':
      return planAttribute(files, target, request.name, request.value);
  }

  return NO_MAPPING;
}

/** The line where a plan's change lands, for messages ("App.tsx, line 12"). */
export function changedLine(before: string, after: string) {
  let index = 0;

  while (index < before.length && before[index] === after[index]) {
    index++;
  }

  return lineAt(after, index);
}
