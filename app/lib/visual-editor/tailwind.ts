/*
 * Tailwind class edits for the visual editor. A class list is edited one
 * group at a time (padding, text colour, radius…): the base tokens of that
 * group are replaced in place (p-4 → p-6, text-gray-900 → text-slate-900),
 * variant tokens (hover:, md:, dark:) are left alone, and every other token
 * and the whitespace between them stay exactly as written.
 */

export type TokenGroup =
  | 'padding'
  | 'padding-x'
  | 'padding-y'
  | 'margin'
  | 'margin-x'
  | 'margin-y'
  | 'text-color'
  | 'bg-color'
  | 'font-size'
  | 'font-weight'
  | 'text-align'
  | 'radius'
  | 'hidden';

export interface ParsedToken {
  raw: string;

  /** Everything before the utility, e.g. "md:hover:" ("" for a base token). */
  variant: string;
  important: boolean;
  negative: boolean;

  /** The utility without variant, "!" or "-", e.g. "p-4". */
  utility: string;
}

export function parseToken(raw: string): ParsedToken {
  // The last ":" outside [brackets] ends the variant.
  let depth = 0;
  let split = -1;

  for (let index = 0; index < raw.length; index++) {
    const char = raw[index];

    if (char === '[') {
      depth++;
    } else if (char === ']') {
      depth--;
    } else if (char === ':' && depth === 0) {
      split = index;
    }
  }

  const variant = raw.slice(0, split + 1);

  let utility = raw.slice(split + 1);
  let important = false;

  if (utility.startsWith('!')) {
    important = true;
    utility = utility.slice(1);
  } else if (utility.endsWith('!')) {
    important = true;
    utility = utility.slice(0, -1);
  }

  const negative = utility.startsWith('-');

  return { raw, variant, important, negative, utility: negative ? utility.slice(1) : utility };
}

const FONT_SIZES = ['xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl', '6xl', '7xl', '8xl', '9xl'];
const FONT_WEIGHTS = ['thin', 'extralight', 'light', 'normal', 'medium', 'semibold', 'bold', 'extrabold', 'black'];
const TEXT_ALIGN = ['left', 'center', 'right', 'justify', 'start', 'end'];
const TEXT_OTHER = /^text-(wrap|nowrap|balance|pretty|ellipsis|clip|opacity-.*)$/;

const BG_OTHER =
  /^bg-(fixed|local|scroll|clip-.*|origin-.*|repeat.*|no-repeat|cover|contain|auto|center|top|bottom|left|right|left-top|left-bottom|right-top|right-bottom|none|gradient-.*|blend-.*|opacity-.*|\[(url|length|position|size|image):.*\]|\[url\(.*)$/;

/** The group a single token belongs to, or null. Variant tokens (hover:p-4) belong to no group. */
export function groupOf(raw: string): TokenGroup | null {
  const token = parseToken(raw);

  if (token.variant) {
    return null;
  }

  const { utility } = token;

  if (utility === 'hidden') {
    return 'hidden';
  }

  let match = /^([pm])([xytrblse]?)-(.+)$/.exec(utility);

  if (match) {
    const family = match[1] === 'p' ? 'padding' : 'margin';

    if (!match[2]) {
      return family;
    }

    return /[xlrse]/.test(match[2]) ? `${family}-x` : `${family}-y`;
  }

  if (/^rounded(-.+)?$/.test(utility)) {
    return 'radius';
  }

  match = /^font-(.+)$/.exec(utility);

  if (match) {
    return FONT_WEIGHTS.includes(match[1]) || /^\[\d+\]$/.test(match[1]) ? 'font-weight' : null;
  }

  match = /^text-(.+)$/.exec(utility);

  if (match) {
    const value = match[1];

    if (FONT_SIZES.includes(value) || /^\[(length:|\d)/.test(value) || /^(xs|sm|base|lg|\d?xl)\/.+$/.test(value)) {
      return 'font-size';
    }

    if (TEXT_ALIGN.includes(value)) {
      return 'text-align';
    }

    return TEXT_OTHER.test(utility) ? null : 'text-color';
  }

  if (/^bg-.+$/.test(utility)) {
    return BG_OTHER.test(utility) ? null : 'bg-color';
  }

  return null;
}

/** Setting a group also clears the narrower groups it covers (p-6 replaces px-4 and pt-2). */
const COVERS: Record<TokenGroup, TokenGroup[]> = {
  padding: ['padding', 'padding-x', 'padding-y'],
  'padding-x': ['padding-x'],
  'padding-y': ['padding-y'],
  margin: ['margin', 'margin-x', 'margin-y'],
  'margin-x': ['margin-x'],
  'margin-y': ['margin-y'],
  'text-color': ['text-color'],
  'bg-color': ['bg-color'],
  'font-size': ['font-size'],
  'font-weight': ['font-weight'],
  'text-align': ['text-align'],
  radius: ['radius'],
  hidden: ['hidden'],
};

/** The base token of a group in a class list (the last one wins in CSS order of writing). */
export function currentToken(classList: string, group: TokenGroup): string | null {
  const tokens = classList.split(/\s+/).filter((token) => groupOf(token) === group);

  return tokens.length ? tokens[tokens.length - 1] : null;
}

/** True when the class list sets anything in the group, base tokens only. */
export function hasGroup(classList: string, group: TokenGroup) {
  return classList.split(/\s+/).some((token) => COVERS[group].includes(groupOf(token) as TokenGroup));
}

/**
 * Sets a group's token in a class list: replaces the first base token of the
 * group (and its narrower groups) in place, removes the others, or appends
 * when there is none. `token: null` removes the group.
 */
export function setGroupToken(classList: string, group: TokenGroup, token: string | null): string {
  const parts = classList.split(/(\s+)/);
  const covered = COVERS[group];

  let placed = false;

  const kept: string[] = [];

  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];

    if (index % 2 === 1 || !part) {
      kept.push(part);
      continue;
    }

    const partGroup = groupOf(part);

    if (partGroup && covered.includes(partGroup)) {
      if (!placed && token) {
        kept.push(token);
        placed = true;
      } else {
        // Drop the token and the whitespace before it (or after it, at the start).
        if (kept.length && /^\s+$/.test(kept[kept.length - 1])) {
          kept.pop();
        } else if (/^\s+$/.test(parts[index + 1] ?? '')) {
          index++;
        }
      }

      continue;
    }

    kept.push(part);
  }

  let result = kept.join('');

  if (token && !placed) {
    const trailing = /\s*$/.exec(result)?.[0] ?? '';
    const body = result.slice(0, result.length - trailing.length);
    result = `${body}${body ? ' ' : ''}${token}${trailing}`;
  }

  return result;
}

/* ---------- Values offered in the panel ---------- */

export const SPACING = ['0', '1', '2', '3', '4', '5', '6', '8', '10', '12', '16', '20'];
export const RADII = ['none', 'sm', '', 'md', 'lg', 'xl', '2xl', '3xl', 'full'];
export const SIZES = ['xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl', '6xl'];
export const WEIGHTS = ['light', 'normal', 'medium', 'semibold', 'bold', 'extrabold'];
export const ALIGNS = ['left', 'center', 'right', 'justify'];

const SPACING_PREFIX: Partial<Record<TokenGroup, string>> = {
  padding: 'p',
  'padding-x': 'px',
  'padding-y': 'py',
  margin: 'm',
  'margin-x': 'mx',
  'margin-y': 'my',
};

/** The token for a value in a group: ("padding-x", "4") → "px-4", ("radius", "") → "rounded". */
export function tokenFor(group: TokenGroup, value: string): string {
  const spacing = SPACING_PREFIX[group];

  if (spacing) {
    return `${spacing}-${value}`;
  }

  switch (group) {
    case 'text-color':
      return `text-${value}`;
    case 'bg-color':
      return `bg-${value}`;
    case 'font-size':
      return `text-${value}`;
    case 'font-weight':
      return `font-${value}`;
    case 'text-align':
      return `text-${value}`;
    case 'radius':
      return value ? `rounded-${value}` : 'rounded';
    case 'hidden':
      return 'hidden';
  }

  return value;
}

/** The value part of a group's token: "px-4" → "4", "rounded" → "", "text-blue-500" → "blue-500". */
export function valueOf(group: TokenGroup, token: string | null): string | null {
  if (!token) {
    return null;
  }

  const { utility } = parseToken(token);

  if (group === 'radius') {
    return utility === 'rounded' ? '' : utility.replace(/^rounded-/, '');
  }

  return utility.replace(/^[a-z]+-/, '');
}

/** A colour written as a Tailwind value: "#1E40AF" → "[#1e40af]". */
export function customColor(hex: string): string | null {
  const value = hex.trim().toLowerCase();

  return /^#([\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/.test(value) ? `[${value}]` : null;
}

/* ---------- Colours ---------- */

export const PALETTE: Record<string, string[]> = {
  slate: ['f8fafc', 'f1f5f9', 'e2e8f0', 'cbd5e1', '94a3b8', '64748b', '475569', '334155', '1e293b', '0f172a', '020617'],
  gray: ['f9fafb', 'f3f4f6', 'e5e7eb', 'd1d5db', '9ca3af', '6b7280', '4b5563', '374151', '1f2937', '111827', '030712'],
  zinc: ['fafafa', 'f4f4f5', 'e4e4e7', 'd4d4d8', 'a1a1aa', '71717a', '52525b', '3f3f46', '27272a', '18181b', '09090b'],
  neutral: [
    'fafafa',
    'f5f5f5',
    'e5e5e5',
    'd4d4d4',
    'a3a3a3',
    '737373',
    '525252',
    '404040',
    '262626',
    '171717',
    '0a0a0a',
  ],
  stone: ['fafaf9', 'f5f5f4', 'e7e5e4', 'd6d3d1', 'a8a29e', '78716c', '57534e', '44403c', '292524', '1c1917', '0c0a09'],
  red: ['fef2f2', 'fee2e2', 'fecaca', 'fca5a5', 'f87171', 'ef4444', 'dc2626', 'b91c1c', '991b1b', '7f1d1d', '450a0a'],
  orange: [
    'fff7ed',
    'ffedd5',
    'fed7aa',
    'fdba74',
    'fb923c',
    'f97316',
    'ea580c',
    'c2410c',
    '9a3412',
    '7c2d12',
    '431407',
  ],
  amber: ['fffbeb', 'fef3c7', 'fde68a', 'fcd34d', 'fbbf24', 'f59e0b', 'd97706', 'b45309', '92400e', '78350f', '451a03'],
  yellow: [
    'fefce8',
    'fef9c3',
    'fef08a',
    'fde047',
    'facc15',
    'eab308',
    'ca8a04',
    'a16207',
    '854d0e',
    '713f12',
    '422006',
  ],
  lime: ['f7fee7', 'ecfccb', 'd9f99d', 'bef264', 'a3e635', '84cc16', '65a30d', '4d7c0f', '3f6212', '365314', '1a2e05'],
  green: ['f0fdf4', 'dcfce7', 'bbf7d0', '86efac', '4ade80', '22c55e', '16a34a', '15803d', '166534', '14532d', '052e16'],
  emerald: [
    'ecfdf5',
    'd1fae5',
    'a7f3d0',
    '6ee7b7',
    '34d399',
    '10b981',
    '059669',
    '047857',
    '065f46',
    '064e3b',
    '022c22',
  ],
  teal: ['f0fdfa', 'ccfbf1', '99f6e4', '5eead4', '2dd4bf', '14b8a6', '0d9488', '0f766e', '115e59', '134e4a', '042f2e'],
  cyan: ['ecfeff', 'cffafe', 'a5f3fc', '67e8f9', '22d3ee', '06b6d4', '0891b2', '0e7490', '155e75', '164e63', '083344'],
  sky: ['f0f9ff', 'e0f2fe', 'bae6fd', '7dd3fc', '38bdf8', '0ea5e9', '0284c7', '0369a1', '075985', '0c4a6e', '082f49'],
  blue: ['eff6ff', 'dbeafe', 'bfdbfe', '93c5fd', '60a5fa', '3b82f6', '2563eb', '1d4ed8', '1e40af', '1e3a8a', '172554'],
  indigo: [
    'eef2ff',
    'e0e7ff',
    'c7d2fe',
    'a5b4fc',
    '818cf8',
    '6366f1',
    '4f46e5',
    '4338ca',
    '3730a3',
    '312e81',
    '1e1b4b',
  ],
  violet: [
    'f5f3ff',
    'ede9fe',
    'ddd6fe',
    'c4b5fd',
    'a78bfa',
    '8b5cf6',
    '7c3aed',
    '6d28d9',
    '5b21b6',
    '4c1d95',
    '2e1065',
  ],
  purple: [
    'faf5ff',
    'f3e8ff',
    'e9d5ff',
    'd8b4fe',
    'c084fc',
    'a855f7',
    '9333ea',
    '7e22ce',
    '6b21a8',
    '581c87',
    '3b0764',
  ],
  fuchsia: [
    'fdf4ff',
    'fae8ff',
    'f5d0fe',
    'f0abfc',
    'e879f9',
    'd946ef',
    'c026d3',
    'a21caf',
    '86198f',
    '701a75',
    '4a044e',
  ],
  pink: ['fdf2f8', 'fce7f3', 'fbcfe8', 'f9a8d4', 'f472b6', 'ec4899', 'db2777', 'be185d', '9d174d', '831843', '500724'],
  rose: ['fff1f2', 'ffe4e6', 'fecdd3', 'fda4af', 'fb7185', 'f43f5e', 'e11d48', 'be123c', '9f1239', '881337', '4c0519'],
};

export const SHADES = ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950'];

/** CSS colour for a colour value ("blue-500", "white", "[#123456]"), or null when it is a theme name. */
export function colorOf(value: string, theme: ThemeColor[] = []): string | null {
  if (value === 'white') {
    return '#ffffff';
  }

  if (value === 'black') {
    return '#000000';
  }

  if (value === 'transparent') {
    return 'transparent';
  }

  const arbitrary = /^\[(?:color:)?(#[\da-f]{3,8}|rgba?\([^\]]+\)|hsla?\([^\]]+\))\]$/i.exec(value);

  if (arbitrary) {
    return arbitrary[1].replace(/_/g, ' ');
  }

  const [base] = value.split('/');
  const match = /^([a-z]+)-(\d{2,3})$/.exec(base);

  if (match && PALETTE[match[1]]) {
    const index = SHADES.indexOf(match[2]);
    return index >= 0 ? `#${PALETTE[match[1]][index]}` : null;
  }

  return theme.find((color) => color.name === value)?.css ?? null;
}

export interface ThemeColor {
  /** Value used in classes: "primary", "brand-500". */
  name: string;

  /** A literal CSS colour from the config when there is one. */
  css: string | null;
}

/** Index just after the {…} block whose "{" is at `start`. */
function blockEnd(source: string, start: number) {
  let depth = 0;

  for (let index = start; index < source.length; index++) {
    if (source[index] === '{') {
      depth++;
    } else if (source[index] === '}') {
      depth--;

      if (depth === 0) {
        return index + 1;
      }
    }
  }

  return source.length;
}

function literalColor(value: string) {
  const match = /^\s*['"`]([^'"`]+)['"`]/.exec(value);

  if (!match) {
    return null;
  }

  return /^(#[\da-f]{3,8}|rgba?\(|hsla?\(|oklch\()/i.test(match[1]) && !match[1].includes('var(') ? match[1] : null;
}

/** Top-level `key: value` pairs of an object literal body. */
function entries(body: string): Array<[string, string]> {
  const result: Array<[string, string]> = [];
  const pattern = /(['"]?)([\w-]+)\1\s*:\s*/g;

  let match: RegExpExecArray | null;

  while ((match = pattern.exec(body))) {
    // Only keys at the top level of this body.
    const before = body.slice(0, match.index);

    if ((before.match(/\{/g)?.length ?? 0) !== (before.match(/\}/g)?.length ?? 0)) {
      continue;
    }

    const valueStart = match.index + match[0].length;
    const valueEnd = body[valueStart] === '{' ? blockEnd(body, valueStart) : body.indexOf(',', valueStart);
    result.push([match[2], body.slice(valueStart, valueEnd === -1 ? body.length : valueEnd)]);
    pattern.lastIndex = valueEnd === -1 ? body.length : valueEnd;
  }

  return result;
}

/**
 * The project's own colour names: from `colors` in tailwind.config (theme or
 * theme.extend) and from `--color-*` variables in an @theme block (Tailwind 4).
 */
export function themeColors(sources: { config?: string; css?: string }): ThemeColor[] {
  const found = new Map<string, string | null>();
  const config = sources.config ?? '';
  const colorsKey = /\bcolors\s*:\s*\{/g;

  let match: RegExpExecArray | null;

  while ((match = colorsKey.exec(config))) {
    const start = match.index + match[0].length - 1;
    const body = config.slice(start + 1, blockEnd(config, start) - 1);

    for (const [name, value] of entries(body)) {
      if (value.trim().startsWith('{')) {
        for (const [shade, shadeValue] of entries(value.trim().slice(1, -1))) {
          found.set(shade === 'DEFAULT' ? name : `${name}-${shade}`, literalColor(shadeValue));
        }
      } else {
        found.set(name, literalColor(value));
      }
    }
  }

  for (const variable of (sources.css ?? '').matchAll(/--color-([\w-]+)\s*:\s*([^;]+);/g)) {
    found.set(variable[1], /var\(/.test(variable[2]) ? null : variable[2].trim());
  }

  return [...found]
    .filter(([name]) => !['inherit', 'current', 'transparent'].includes(name))
    .map(([name, css]) => ({ name, css }));
}

/** Colour values the project's code already uses, most used first. */
export function usedColors(sources: string[], limit = 10): string[] {
  const counts = new Map<string, number>();

  for (const source of sources) {
    for (const match of source.matchAll(
      /(?:^|[\s"'`:])(?:text|bg|border|from|to|via|ring)-([a-z]+-(?:50|[1-9]00|950)|white|black)(?![\w-])/g,
    )) {
      counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
    }
  }

  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([value]) => value);
}
