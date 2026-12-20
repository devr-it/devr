import { z } from 'zod';

/*
 * The team library: design systems and skills that can be summoned per project
 * or per message. Shared by the client (editor, previews) and the server
 * (validation, prompt rendering). The server only ever renders items it loaded
 * from the database by id, never text sent by the client.
 */

export type LibraryKind = 'design' | 'skill';

const hex = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Use a 6-digit hex color like #0B5FD6');

const colorsSchema = z.object({
  primary: hex,
  primaryText: hex,
  accent: hex,
  background: hex,
  surface: hex,
  text: hex,
  muted: hex,
  border: hex,
  success: hex,
  warning: hex,
  danger: hex,
});

export const MAX_LOGO_SVG = 60_000;

/*
 * A brand logo kept as SVG text, so builds can write it into the app. Only
 * plain drawing markup is accepted: no scripts, event handlers, embedded HTML,
 * external references or entity declarations.
 */
export function isSafeSvg(svg: string) {
  const text = svg.trim();

  return (
    text.length > 0 &&
    text.length <= MAX_LOGO_SVG &&
    /^<svg[\s>]/i.test(text) &&
    /<\/svg>$/i.test(text) &&
    !/<\s*(script|foreignObject|iframe|object|embed|image|a)\b/i.test(text) &&
    !/@import|url\(\s*['"]?(?!#)/i.test(text) &&
    !/href\s*=\s*['"](?!#)/i.test(text) &&
    !/\son[a-z]+\s*=/i.test(text) &&
    !/(javascript|data|https?):/i.test(text.replace(/xmlns(:\w+)?="[^"]*"/g, '')) &&
    !/<!(DOCTYPE|ENTITY)/i.test(text)
  );
}

/** The SVG element of a file, without XML prolog and comments; null when unsafe. */
export function cleanSvg(raw: string): string | null {
  const start = raw.search(/<svg[\s>]/i);
  const end = raw.toLowerCase().lastIndexOf('</svg>');

  if (start < 0 || end < start) {
    return null;
  }

  const svg = raw
    .slice(start, end + 6)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return isSafeSvg(svg) ? svg : null;
}

export const designTokensSchema = z.object({
  mode: z.enum(['light', 'dark', 'both']),
  colors: colorsSchema,

  /** Dark-mode colours, when the brand defines them (mode "both" or "dark"). */
  dark: colorsSchema.optional(),
  logoSvg: z.string().max(MAX_LOGO_SVG).refine(isSafeSvg, 'The logo SVG has unsupported content').optional(),
  fonts: z.object({
    heading: z.string().trim().min(1).max(60),
    body: z.string().trim().min(1).max(60),
  }),
  radius: z.number().int().min(0).max(32),
  density: z.enum(['compact', 'comfortable', 'spacious']),
  shadow: z.enum(['none', 'soft', 'strong']),
});

export type DesignTokens = z.infer<typeof designTokensSchema>;

export const COLOR_LABELS: Record<keyof DesignTokens['colors'], string> = {
  primary: 'Primary',
  primaryText: 'Text on primary',
  accent: 'Accent',
  background: 'Background',
  surface: 'Surface',
  text: 'Text',
  muted: 'Muted text',
  border: 'Border',
  success: 'Success',
  warning: 'Warning',
  danger: 'Danger',
};

export const FONT_CHOICES = [
  'System (SF Pro / Segoe)',
  'Inter',
  'IBM Plex Sans',
  'IBM Plex Sans Arabic',
  'Cairo',
  'Tajawal',
  'Roboto',
  'Nunito',
  'Poppins',
  'Manrope',
  'DM Sans',
  'Space Grotesk',
  'Plus Jakarta Sans',
  'Playfair Display',
  'Source Serif 4',
  'JetBrains Mono',
];

export const DEFAULT_TOKENS: DesignTokens = {
  mode: 'light',
  colors: {
    primary: '#0B5FD6',
    primaryText: '#FFFFFF',
    accent: '#5E5CE6',
    background: '#F5F5F7',
    surface: '#FFFFFF',
    text: '#1C1C1E',
    muted: '#6E6E73',
    border: '#E5E5EA',
    success: '#34C759',
    warning: '#FF9F0A',
    danger: '#FF3B30',
  },
  fonts: { heading: 'System (SF Pro / Segoe)', body: 'System (SF Pro / Segoe)' },
  radius: 12,
  density: 'comfortable',
  shadow: 'soft',
};

export const libraryInputSchema = z
  .object({
    kind: z.enum(['design', 'skill']),
    name: z.string().trim().min(1, 'Give it a name').max(60),
    description: z.string().trim().max(240).default(''),
    icon: z
      .string()
      .trim()
      .regex(/^i-ph:[a-z0-9-]+$/)
      .max(60)
      .or(z.literal(''))
      .default(''),
    instructions: z.string().max(100_000).default(''),
    tags: z.array(z.string().trim().min(1).max(24)).max(8).default([]),
    tokens: designTokensSchema.nullable().default(null),
    visibility: z.enum(['team', 'private']).default('team'),
  })
  .superRefine((value, ctx) => {
    if (value.kind === 'design' && !value.tokens) {
      ctx.addIssue({ code: 'custom', message: 'A design system needs its tokens', path: ['tokens'] });
    }

    if (value.kind === 'skill' && value.instructions.trim().length < 20) {
      ctx.addIssue({
        code: 'custom',
        message: 'Write the skill instructions (at least a sentence)',
        path: ['instructions'],
      });
    }
  });

export type LibraryInput = z.infer<typeof libraryInputSchema>;

export interface LibraryItem {
  id: string;
  kind: LibraryKind;
  name: string;
  description: string;
  icon: string;
  instructions: string;
  tags: string[];
  tokens: DesignTokens | null;
  visibility: 'team' | 'private';
  isDefault: boolean;
  builtIn: boolean;
  createdBy: string | null;
  createdById: string | null;
  updatedAt: string;
  canEdit: boolean;

  /** Set in list results, where a skill's instructions are only a preview: the full length. */
  size?: number;
}

/** Skills a project can keep attached. */
export const MAX_PROJECT_SKILLS = 50;

/** Prompt budget for skills: each one and all together, in characters. */
export const SKILL_PROMPT_EACH = 16_000;
export const SKILL_PROMPT_TOTAL = 60_000;

export interface LibrarySelection {
  designId: string | null;
  skillIds: string[];
}

export const selectionSchema = z.object({
  designId: z.string().uuid().nullable().optional(),
  skillIds: z.array(z.string().uuid()).max(MAX_PROJECT_SKILLS).optional(),
});

/* ---------- CSS / font helpers (previews and prompts) ---------- */

export function fontStack(font: string): string {
  if (font.startsWith('System')) {
    return `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif`;
  }

  const serif = /Playfair|Serif/.test(font);
  const mono = /Mono/.test(font);

  return `"${font}", ${mono ? 'ui-monospace, monospace' : serif ? 'Georgia, serif' : 'system-ui, sans-serif'}`;
}

export function googleFontsHref(tokens: DesignTokens): string | null {
  const families = [...new Set([tokens.fonts.heading, tokens.fonts.body])].filter((font) => !font.startsWith('System'));

  if (families.length === 0) {
    return null;
  }

  return `https://fonts.googleapis.com/css2?${families
    .map((font) => `family=${encodeURIComponent(font).replace(/%20/g, '+')}:wght@400;500;600;700`)
    .join('&')}&display=swap`;
}

const DENSITY_TEXT = {
  compact: 'compact: 8px base spacing, 32-36px controls, tables and lists favour information density',
  comfortable: 'comfortable: 8px grid, 40-44px controls, generous but not airy spacing',
  spacious: 'spacious: 8px grid with large section gaps (64px+), 48px controls, lots of whitespace',
};

const SHADOW_TEXT = {
  none: 'no shadows; separate surfaces with borders and background contrast',
  soft: 'soft, low-opacity layered shadows on raised surfaces only',
  strong: 'pronounced shadows or offset shadows as a visible part of the style',
};

/* ---------- prompt rendering (server uses these with DB-loaded items) ---------- */

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n…(truncated)` : text);

export function renderDesignSystemPrompt(item: Pick<LibraryItem, 'name' | 'description' | 'instructions' | 'tokens'>) {
  const tokens = item.tokens ?? DEFAULT_TOKENS;

  const toVars = (colors: DesignTokens['colors'], indent: string) =>
    Object.entries(colors)
      .map(([key, value]) => `${indent}--color-${key.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}: ${value};`)
      .join('\n');

  const vars = toVars(tokens.colors, '  ');

  const darkBlock = tokens.dark
    ? `\n.dark, [data-theme="dark"] {\n${toVars(tokens.dark, '  ')}\n}\n@media (prefers-color-scheme: dark) {\n  :root:not([data-theme="light"]) {\n${toVars(tokens.dark, '    ')}\n  }\n}`
    : '';
  const logo = tokens.logoSvg
    ? `\nLogo: write this exact SVG to public/brand/logo.svg (do not redraw it) and use it in the app header, sign-in screen and favicon:\n${tokens.logoSvg}\n`
    : '';

  const fonts = googleFontsHref(tokens);

  return `<design_system name="${item.name.replace(/"/g, "'")}">
The user selected this design system. Use it for every screen you create or change; it overrides any other design guidance, including the default style rules.
${item.description ? `About: ${item.description}\n` : ''}
Tokens: define these once (CSS variables in the global stylesheet, mirrored in the Tailwind theme if Tailwind is used) and reference them everywhere. Do not hard-code other colors. A starter with a UI kit already has these variables in src/index.css: set their values there (dark palette in its dark block) and keep building with the kit.
:root {
${vars}
  --radius: ${tokens.radius}px;
  --font-heading: ${fontStack(tokens.fonts.heading)};
  --font-body: ${fontStack(tokens.fonts.body)};
}${darkBlock}
- Color mode: ${
    tokens.dark
      ? tokens.mode === 'dark'
        ? 'dark first, using the dark palette above'
        : 'support light and dark with the two palettes above, following the system setting'
      : tokens.mode === 'both'
        ? 'support light and dark (derive the dark palette from these tokens)'
        : tokens.mode
  }.
- Typography: headings in ${tokens.fonts.heading}, body in ${tokens.fonts.body}.${fonts ? ` Load them with <link href="${fonts}" rel="stylesheet">.` : ''}
- Corners: ${tokens.radius}px for controls and cards (larger containers may use up to ${Math.min(tokens.radius * 2, 32)}px).
- Density: ${DENSITY_TEXT[tokens.density]}.
- Elevation: ${SHADOW_TEXT[tokens.shadow]}.
- Use primary for the main action on a screen only; accent for highlights; success/warning/danger only for status.
${logo}${item.instructions.trim() ? `\nGuidelines:\n${clip(item.instructions.trim(), 8000)}\n` : ''}</design_system>`;
}

export function renderSkillsPrompt(items: Pick<LibraryItem, 'name' | 'instructions'>[]) {
  if (items.length === 0) {
    return '';
  }

  let budget = SKILL_PROMPT_TOTAL;

  // Within the budget each skill comes whole (up to SKILL_PROMPT_EACH); past it, only its name.
  const body = items
    .map((item) => {
      const name = item.name.replace(/"/g, "'");
      const text = clip(item.instructions.trim(), Math.min(SKILL_PROMPT_EACH, budget));

      if (budget < 400) {
        return `<skill name="${name}">(left out: the skills for this request are too long together)</skill>`;
      }

      budget -= text.length;

      return `<skill name="${name}">\n${text}\n</skill>`;
    })
    .join('\n');

  return `<team_skills>
These team skills were chosen for this request. Follow them whenever they apply.
${body}
</team_skills>`;
}

/** "@Midnight Fintech" style mentions: case-insensitive name match at a word boundary. */
export function findMentions(text: string, items: Pick<LibraryItem, 'id' | 'name'>[]) {
  const found: string[] = [];
  const lower = text.toLowerCase();

  for (const item of [...items].sort((a, b) => b.name.length - a.name.length)) {
    if (lower.includes(`@${item.name.toLowerCase()}`)) {
      found.push(item.id);
    }
  }

  return found;
}
