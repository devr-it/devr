/*
 * What the visual edit panel shows for a selected element: which sections
 * apply, the current value of each control (read from the element's Tailwind
 * classes), plain-words labels for undo, and the message sent when a change
 * is handed to the AI.
 */

import { describeLoc } from './source-edit';
import { currentToken, valueOf, type TokenGroup } from './tailwind';

/** What the preview reports about the selected element (see public/inspector-script.js). */
export interface VisualSelection {
  tagName: string;
  loc: string | null;
  use: string | null;

  /** The element's own class attribute, as rendered. */
  classAttr: string;

  /** Rendered text (textContent), trimmed to a reasonable length. */
  text: string;

  /** Only text inside (no child elements): the text can be edited in place. */
  textOnly: boolean;
  isImage: boolean;
  src?: string;

  /** How many elements on the page come from the same place in the code (lists, repeated components). */
  count: number;
  hidden?: boolean;
  computed?: Record<string, string>;
  rect?: { x: number; y: number; width: number; height: number };
}

export interface PanelSections {
  text: boolean;
  typography: boolean;
  colors: boolean;
  spacing: boolean;
  radius: boolean;
  image: boolean;
}

const TEXT_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'span',
  'a',
  'button',
  'label',
  'li',
  'strong',
  'em',
  'small',
  'blockquote',
  'td',
  'th',
  'figcaption',
  'dt',
  'dd',
  'b',
  'i',
]);

export function panelSections(selection: VisualSelection): PanelSections {
  const tag = selection.tagName.toLowerCase();
  const hasText = selection.textOnly && selection.text.trim().length > 0;

  return {
    text: hasText,
    typography: hasText || TEXT_TAGS.has(tag),
    colors: tag !== 'img',
    spacing: true,
    radius: true,
    image: selection.isImage,
  };
}

export interface SideValues {
  all: string | null;
  x: string | null;
  y: string | null;
}

function sides(classAttr: string, all: TokenGroup, x: TokenGroup, y: TokenGroup): SideValues {
  const whole = valueOf(all, currentToken(classAttr, all));

  return {
    all: whole,
    x: valueOf(x, currentToken(classAttr, x)) ?? whole,
    y: valueOf(y, currentToken(classAttr, y)) ?? whole,
  };
}

export interface PanelValues {
  padding: SideValues;
  margin: SideValues;
  textColor: string | null;
  bgColor: string | null;
  size: string | null;
  weight: string | null;
  align: string | null;
  radius: string | null;
  hidden: boolean;
}

export function panelValues(classAttr: string): PanelValues {
  return {
    padding: sides(classAttr, 'padding', 'padding-x', 'padding-y'),
    margin: sides(classAttr, 'margin', 'margin-x', 'margin-y'),
    textColor: valueOf('text-color', currentToken(classAttr, 'text-color')),
    bgColor: valueOf('bg-color', currentToken(classAttr, 'bg-color')),
    size: valueOf('font-size', currentToken(classAttr, 'font-size')),
    weight: valueOf('font-weight', currentToken(classAttr, 'font-weight')),
    align: valueOf('text-align', currentToken(classAttr, 'text-align')),
    radius: valueOf('radius', currentToken(classAttr, 'radius')),
    hidden: currentToken(classAttr, 'hidden') !== null,
  };
}

const GROUP_LABEL: Record<TokenGroup, string> = {
  padding: 'Padding',
  'padding-x': 'Horizontal padding',
  'padding-y': 'Vertical padding',
  margin: 'Margin',
  'margin-x': 'Horizontal margin',
  'margin-y': 'Vertical margin',
  'text-color': 'Text colour',
  'bg-color': 'Background',
  'font-size': 'Font size',
  'font-weight': 'Font weight',
  'text-align': 'Alignment',
  radius: 'Corners',
  hidden: 'Visibility',
};

/** "Padding 4 → 6", "Hidden", "Background removed". */
export function changeLabel(group: TokenGroup, before: string | null, after: string | null): string {
  if (group === 'hidden') {
    return after ? 'Hidden' : 'Shown';
  }

  const label = GROUP_LABEL[group];
  const show = (value: string | null) => (value === '' ? 'default' : value);

  if (after === null) {
    return `${label} removed`;
  }

  return before === null ? `${label} ${show(after)}` : `${label} ${show(before)} → ${show(after)}`;
}

export function textLabel(before: string, after: string) {
  const short = (text: string) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    return clean.length > 28 ? `${clean.slice(0, 27).trimEnd()}…` : clean;
  };

  return `Text “${short(before)}” → “${short(after)}”`;
}

/** A short name for the element: "button “Save”", "image", "section". */
export function selectionName(selection: VisualSelection) {
  const tag = selection.tagName.toLowerCase();
  const text = selection.text.replace(/\s+/g, ' ').trim();

  if (selection.isImage) {
    return 'image';
  }

  return text && text.length <= 40 ? `${tag} “${text}”` : tag;
}

/**
 * The chat message for a change made by the AI: what the person asked, plus
 * where the element lives so the AI edits the right spot.
 */
export function askAiPrompt(selection: VisualSelection, request: string, note?: string): string {
  const lines = [
    request.trim(),
    '',
    `This is about the element I selected in the preview: ${selectionName(selection)}.`,
  ];

  const at = describeLoc(selection.loc);
  const usedAt = describeLoc(selection.use);

  if (at) {
    lines.push(`It is written in ${at}${usedAt && usedAt !== at ? ` and used in ${usedAt}` : ''}.`);
  } else if (usedAt) {
    lines.push(`It is used in ${usedAt}.`);
  }

  if (selection.classAttr.trim()) {
    lines.push(`Its classes: ${selection.classAttr.trim()}`);
  }

  if (selection.count > 1) {
    lines.push(`It appears ${selection.count} times on the page (a list or a repeated component).`);
  }

  if (note) {
    lines.push(`The visual editor could not make this change directly: ${note}`);
  }

  return lines.join('\n');
}

/** True when the project styles with Tailwind (config file or dependency). */
export function usesTailwind(files: Record<string, string>) {
  return Object.entries(files).some(
    ([path, content]) =>
      /(^|\/)tailwind\.config\.[cm]?[jt]s$/.test(path) ||
      (/(^|\/)package\.json$/.test(path) && /"(tailwindcss|@tailwindcss\/vite)"/.test(content)),
  );
}

/** A file name safe for public/: lower-case words, the original extension. */
export function publicFileName(name: string, taken: (candidate: string) => boolean) {
  const file = name.split(/[\\/]/).pop() ?? '';
  const dot = file.lastIndexOf('.');
  const extension = dot > 0 ? file.slice(dot + 1).toLowerCase() : '';
  const safeExtension = /^(png|jpe?g|gif|webp|svg|avif|ico)$/.test(extension) ? extension : 'png';

  const base =
    (dot > 0 ? file.slice(0, dot) : file)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'image';

  let candidate = `${base}.${safeExtension}`;

  for (let index = 2; taken(candidate); index++) {
    candidate = `${base}-${index}.${safeExtension}`;
  }

  return candidate;
}
