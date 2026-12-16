/*
 * Finds an element in the code without a source stamp: for projects made
 * before visual editing stamped data-devr-loc on elements. The element is
 * matched by its exact class attribute, or else by its tag and text; it must
 * match exactly once. The result is a location in the same "file:line:col"
 * form the stamp uses, so the visual editor edits it the same way.
 */

import { lineAt } from '~/lib/visual-editor/jsx-source';

export interface LocateInput {
  /** Source files: path → content. */
  files: Record<string, string>;
  tagName: string;

  /** The element's full class attribute as rendered. */
  classAttr: string;

  /** The element's rendered text. */
  originalText: string;
  hasChildElements: boolean;
}

const SOURCE = /\.(tsx|jsx|html|vue|svelte|astro)$/;
const JSX = /\.(tsx|jsx)$/;

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface Location {
  path: string;
  tagStart: number;

  /** Index of the ">" that closes the opening tag. */
  tagEnd: number;
}

/** End of the opening tag that starts at `start`, skipping JSX expressions and quoted values. */
function openingTagEnd(content: string, start: number) {
  let depth = 0;
  let quote: string | null = null;

  for (let index = start; index < content.length; index++) {
    const char = content[index];

    if (quote) {
      if (char === quote) {
        quote = null;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '{') {
      depth++;
    } else if (char === '}') {
      depth--;
    } else if (char === '>' && depth === 0) {
      return index;
    }
  }

  return -1;
}

function findAll(files: Record<string, string>, pattern: RegExp): Location[] {
  const found: Location[] = [];

  for (const [path, content] of Object.entries(files)) {
    if (!SOURCE.test(path)) {
      continue;
    }

    for (const match of content.matchAll(pattern)) {
      const tagStart = match.index ?? 0;
      const tagEnd = openingTagEnd(content, tagStart);

      if (tagEnd > 0) {
        found.push({ path, tagStart, tagEnd });
      }
    }
  }

  return found;
}

function locate(input: LocateInput): Location | string {
  const tag = input.tagName.toLowerCase();
  const classes = input.classAttr.trim();

  if (classes) {
    const hasClass = new RegExp(`\\b(?:className|class)=(["'])${escapeRegExp(classes)}\\1`);

    const byClass = findAll(input.files, new RegExp(`<${escapeRegExp(tag)}\\b`, 'gi')).filter((location) =>
      hasClass.test(input.files[location.path].slice(location.tagStart, location.tagEnd)),
    );

    if (byClass.length === 1) {
      return byClass[0];
    }
  }

  const text = input.originalText.trim();

  if (text && !input.hasChildElements) {
    // Scan every opening tag (JSX attributes may contain ">"), then check the text right after it.
    const after = new RegExp(`^>\\s*${escapeRegExp(text)}\\s*</${escapeRegExp(tag)}>`, 'i');

    const byText = findAll(input.files, new RegExp(`<${escapeRegExp(tag)}\\b`, 'gi')).filter((location) =>
      after.test(input.files[location.path].slice(location.tagEnd)),
    );

    if (byText.length === 1) {
      return byText[0];
    }

    if (byText.length > 1) {
      return 'This element appears in several places in the code.';
    }
  }

  return 'This element could not be found in the code (it may be built from data or a component).';
}

/** "path:line:col" of the element, or why it could not be found. */
export function fallbackLoc(input: LocateInput): { loc: string } | { reason: string } {
  const jsxOnly = Object.fromEntries(Object.entries(input.files).filter(([path]) => JSX.test(path)));
  const location = locate({ ...input, files: jsxOnly });

  if (typeof location === 'string') {
    return { reason: location };
  }

  const content = input.files[location.path];
  const line = lineAt(content, location.tagStart);
  const col = location.tagStart - (content.lastIndexOf('\n', location.tagStart - 1) + 1) + 1;

  return { loc: `${location.path}:${line}:${col}` };
}

export function isSourceFile(path: string) {
  return SOURCE.test(path) && !/(^|\/)(node_modules|dist|build|\.next)\//.test(path);
}
