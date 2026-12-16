/*
 * UnoCSS setup for Devr.
 *
 * Three things live here:
 *   1. the `i-devr:*` icon set, read from the SVG files in ./icons
 *   2. the colour theme: plain colour ramps, translucent variants, and the
 *      `devr-elements-*` semantic tokens whose values are CSS variables
 *      (defined per light/dark theme in app/styles/variables.scss)
 *   3. a few named helpers and the preset configuration (dark mode follows
 *      the `data-theme` attribute on <html>, not the OS setting)
 */
import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { defineConfig, presetIcons, presetUno, transformerDirectives, type Rule } from 'unocss';

/* ------------------------------------------------------------------------ */
/* Icons                                                                     */
/* ------------------------------------------------------------------------ */

const ICON_PREFIX = 'devr';

type IconLoader = () => Promise<string>;

/** One lazy loader per SVG in ./icons, keyed by the file name without extension. */
const devrIcons: Record<string, IconLoader> = {};

for (const entry of readdirSync('./icons')) {
  if (entry.endsWith('.svg')) {
    devrIcons[entry.slice(0, -'.svg'.length)] = () => readFile(`./icons/${entry}`, 'utf8');
  }
}

/* ------------------------------------------------------------------------ */
/* Colour ramps                                                              */
/* ------------------------------------------------------------------------ */

const RAMP_STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;

type Ramp = Record<number, string>;

/** Pairs ramp steps with hex values, in order. */
function ramp(hexes: string[]): Ramp {
  return Object.fromEntries(hexes.map((hex, index) => [RAMP_STEPS[index], hex]));
}

/** Neutral greys, light to dark. */
const gray = ramp([
  '#FBFBFD',
  '#F5F5F7',
  '#E8E8ED',
  '#D2D2D7',
  '#AEAEB2',
  '#86868B',
  '#6E6E73',
  '#48484A',
  '#2C2C2E',
  '#1C1C1E',
  '#0B0B0D',
]);

const green = ramp([
  '#F0FDF4',
  '#DCFCE7',
  '#BBF7D0',
  '#86EFAC',
  '#4ADE80',
  '#22C55E',
  '#16A34A',
  '#15803D',
  '#166534',
  '#14532D',
  '#052E16',
]);

/** Amber/orange, used for warnings. This ramp stops at 900. */
const orange = ramp([
  '#FFFAEB',
  '#FEEFC7',
  '#FEDF89',
  '#FEC84B',
  '#FDB022',
  '#F79009',
  '#DC6803',
  '#B54708',
  '#93370D',
  '#792E0D',
]);

const red = ramp([
  '#FEF2F2',
  '#FEE2E2',
  '#FECACA',
  '#FCA5A5',
  '#F87171',
  '#EF4444',
  '#DC2626',
  '#B91C1C',
  '#991B1B',
  '#7F1D1D',
  '#450A0A',
]);

const WHITE = '#FFFFFF';

/*
 * The accent is monochrome and flips with the theme: dark ink on light paper,
 * light ink on dark paper. Each step is an RGB triplet variable so opacity
 * modifiers (`bg-accent-500/40`) keep working. `onaccent` is the text colour
 * for content placed on a solid accent fill.
 */
const accent: Ramp = Object.fromEntries(
  RAMP_STEPS.map((step) => [step, `rgb(var(--sy-accent-${step}) / <alpha-value>)`]),
);

const onaccent = 'rgb(var(--sy-on-accent) / <alpha-value>)';

/* ------------------------------------------------------------------------ */
/* Translucent variants (`alpha-<colour>-<percent>`)                          */
/* ------------------------------------------------------------------------ */

const ALPHA_PERCENTAGES = [1, 2, 3, 4, 5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

/** `#RRGGBB` plus an `AA` suffix for each percentage, e.g. 10 -> `#RRGGBB1a`. */
function translucent(hex: string): Record<number, string> {
  const shades: Record<number, string> = {};

  for (const percent of ALPHA_PERCENTAGES) {
    const alphaByte = Math.round((percent * 255) / 100);
    shades[percent] = `${hex}${alphaByte.toString(16).padStart(2, '0')}`;
  }

  return shades;
}

const alpha = {
  white: translucent(WHITE),
  gray: translucent(gray[900]),
  red: translucent(red[500]),

  // The translucent accent is a fixed dark grey, independent of the theme.
  accent: translucent(gray[900]),
};

/* ------------------------------------------------------------------------ */
/* Semantic tokens (`devr-elements-*`)                                        */
/* ------------------------------------------------------------------------ */

/*
 * Every token is written as a dotted path. The path becomes both the theme key
 * (`text-devr-elements-button-primary-text`) and the CSS variable it reads
 * (`--devr-elements-button-primary-text`). Background depths are the one
 * exception: they read the shorter `--devr-elements-bg-depth-N`.
 */
const ELEMENT_TOKENS = [
  'borderColor',
  'borderColorActive',
  'textPrimary',
  'textSecondary',
  'textTertiary',
  'dividerColor',
  'code.background',
  'code.text',
  ...['primary', 'secondary', 'danger'].flatMap((kind) =>
    ['background', 'backgroundHover', 'text'].map((part) => `button.${kind}.${part}`),
  ),
  ...['content', 'background'].flatMap((layer) =>
    ['Default', 'Active', 'Accent', 'Danger'].map((state) => `item.${layer}${state}`),
  ),
  'actions.background',
  'actions.code.background',
  'artifacts.background',
  'artifacts.backgroundHover',
  'artifacts.borderColor',
  'artifacts.inlineCode.background',
  'artifacts.inlineCode.text',
  'messages.background',
  'messages.linkColor',
  'messages.code.background',
  'messages.inlineCode.background',
  'messages.inlineCode.text',
  'icon.success',
  'icon.error',
  'icon.primary',
  'icon.secondary',
  'icon.tertiary',
  'preview.addressBar.background',
  'preview.addressBar.backgroundHover',
  'preview.addressBar.backgroundActive',
  'preview.addressBar.text',
  'preview.addressBar.textActive',
  'terminals.background',
  'terminals.buttonBackground',
  'loader.background',
  'loader.progress',
  'prompt.background',
  'sidebar.dropdownShadow',
  'sidebar.buttonBackgroundDefault',
  'sidebar.buttonBackgroundHover',
  'sidebar.buttonText',
  'cta.background',
  'cta.text',
];

const BACKGROUND_DEPTHS = [1, 2, 3, 4];

type TokenTree = { [key: string]: string | TokenTree };

/** Places `value` at the dotted `path` inside `tree`, creating branches as needed. */
function setPath(tree: TokenTree, path: string, value: string) {
  const keys = path.split('.');
  const leaf = keys.pop()!;

  let branch = tree;

  for (const key of keys) {
    branch[key] ??= {};
    branch = branch[key] as TokenTree;
  }

  branch[leaf] = value;
}

function buildElementTokens(): TokenTree {
  const tree: TokenTree = {};

  for (const path of ELEMENT_TOKENS) {
    setPath(tree, path, `var(--devr-elements-${path.replaceAll('.', '-')})`);
  }

  for (const depth of BACKGROUND_DEPTHS) {
    setPath(tree, `background.depth.${depth}`, `var(--devr-elements-bg-depth-${depth})`);
  }

  return tree;
}

/* ------------------------------------------------------------------------ */
/* Config                                                                    */
/* ------------------------------------------------------------------------ */

/** Dark mode follows the `data-theme` attribute on <html>, not the OS setting. */
const themeSelector = (theme: 'light' | 'dark') => `[data-theme="${theme}"]`;

/* The standard ease-in-out curve, used for theme and panel transitions. */
const EASE = 'cubic-bezier(0.4,0,0.2,1)';

/*
 * Named helpers used across components and stylesheets (`--at-apply`). They sit
 * in the shortcuts layer, ahead of ordinary utilities, so a utility on the same
 * element still wins.
 */
const namedHelpers: Rule[] = [
  ['devr-ease-cubic-bezier', { 'transition-timing-function': EASE }, { layer: 'shortcuts' }],
  [
    'transition-theme',
    {
      'transition-property': 'background-color,border-color,color',
      'transition-timing-function': EASE,
      'transition-duration': '150ms',
    },
    { layer: 'shortcuts' },
  ],
];

export default defineConfig({
  presets: [
    presetUno({
      dark: { light: themeSelector('light'), dark: themeSelector('dark') },
    }),
    presetIcons({
      unit: 'em',
      warn: true,
      collections: { [ICON_PREFIX]: devrIcons },
    }),
  ],

  // Lets stylesheets use @apply and theme('colors.…').
  transformers: [transformerDirectives()],

  theme: {
    colors: {
      white: WHITE,
      gray,
      accent,
      onaccent,
      green,
      orange,
      red,
      alpha,
      devr: { elements: buildElementTokens() },
    },

    // `max-w-chat`: the chat column width, set per layout in the stylesheets.
    maxWidth: { chat: 'var(--chat-max-width)' },
  },

  rules: [
    ...namedHelpers,

    /*
     * Neutralise the `b` utility (a border shorthand) so a stray `b` token in
     * source, such as a minified identifier, never turns into a border.
     */
    ['b', {}],
  ],

  safelist: [
    // Icons can be referenced by computed names, so ship all of them.
    ...Object.keys(devrIcons).map((name) => `i-${ICON_PREFIX}:${name}`),

    // The /design reference page renders these swatches from data.
    ...['accent', 'gray'].flatMap((name) => RAMP_STEPS.map((step) => `bg-${name}-${step}`)),
  ],
});
