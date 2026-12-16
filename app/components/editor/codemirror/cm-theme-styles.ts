/*
 * The editor's look, as a CodeMirror style spec. Every colour is a
 * --cm-* custom property from the app's theme stylesheet, so light and dark
 * share one spec; only sizes come from the editor settings. Kept apart from
 * cm-theme.ts so it can be tested without an editor.
 */

export type StyleSpec = { [selector: string]: string | number | StyleSpec };

/** Selector → rules, the shape EditorView.theme takes. */
export type ThemeSpec = Record<string, StyleSpec>;

/** Text sizes from the editor settings; the gutter follows the text unless given its own. */
export type EditorSizes = { fontSize?: string; gutterFontSize?: string };

const DEFAULT_FONT_SIZE = '12px';

const cssVar = (name: string, fallback?: string) => `var(--cm-${name}${fallback ? `, ${fallback}` : ''})`;

function surface(): ThemeSpec {
  return {
    '&.cm-editor': { height: '100%', background: cssVar('backgroundColor'), color: cssVar('textColor') },
    '.cm-scroller': { lineHeight: '1.5', '&:focus-visible': { outline: 'none' } },
    '.cm-line': { padding: '0 0 0 4px' },
    '.cm-cursor': { borderLeft: `${cssVar('cursor-width')} solid ${cssVar('cursor-backgroundColor')}` },
    '.cm-activeLine': { background: cssVar('activeLineBackgroundColor') },
    '.cm-searchMatch': { backgroundColor: cssVar('searchMatch-backgroundColor') },
    '&.cm-focused > .cm-scroller .cm-matchingBracket': { backgroundColor: cssVar('matching-bracket') },
  };
}

function selection(): ThemeSpec {
  const layer = '> .cm-scroller > .cm-selectionLayer .cm-selectionBackground';

  return {
    [`&.cm-focused ${layer}`]: {
      backgroundColor: `${cssVar('selection-backgroundColorFocused')} !important`,
      opacity: cssVar('selection-backgroundOpacityFocused', '0.3'),
    },
    [`&:not(.cm-focused) ${layer}`]: {
      backgroundColor: cssVar('selection-backgroundColorBlured'),
      opacity: cssVar('selection-backgroundOpacityBlured', '0.3'),
    },
  };
}

const LINE_NUMBERS = '.cm-lineNumbers';
const MONO = ['Roboto Mono', 'monospace'].join(', ');
const NUDGE_DOWN = { transform: 'translateY(2px)' };

function gutters(sizes: EditorSizes): ThemeSpec {
  const gutterSize = sizes.gutterFontSize ?? sizes.fontSize ?? DEFAULT_FONT_SIZE;

  return {
    '.cm-gutters': { background: cssVar('gutter-backgroundColor'), borderRight: 0, color: cssVar('gutter-textColor') },
    '.cm-gutter': {
      [`&${LINE_NUMBERS}`]: { minWidth: '40px', fontFamily: MONO, fontSize: gutterSize },
      '& .cm-activeLineGutter': { background: 'transparent', color: cssVar('gutter-activeLineTextColor') },
      ['&.cm-foldGutter .cm-gutterElement > .fold-icon']: {
        ...NUDGE_DOWN,
        cursor: 'pointer',
        color: cssVar('foldGutter-textColor'),
        '&:hover': { color: cssVar('foldGutter-textColorHover') },
      },
    },
    '.cm-foldGutter .cm-gutterElement': { padding: '0 4px' },
  };
}

function searchPanel(): ThemeSpec {
  const button = (state: string) => cssVar(`search-button-${state}`);
  const small = { fontSize: '12px' };
  const panel = '.cm-panel.cm-search';
  const rounded = { borderRadius: '4px' };

  return {
    '.cm-panels': { borderColor: cssVar('panels-borderColor') },
    '.cm-panels-bottom': { borderTop: `1px solid ${cssVar('panels-borderColor')}`, backgroundColor: 'transparent' },
    [panel]: { padding: '8px', color: cssVar('search-textColor'), background: cssVar('search-backgroundColor') },
    [`${panel} label`]: { ...small, marginLeft: '2px' },
    [`${panel} .cm-button`]: small,
    [`${panel} .cm-textfield`]: small,
    [`${panel} input[type=checkbox]`]: { ...NUDGE_DOWN, position: 'relative', marginRight: '4px' },
    ['.cm-search .cm-button']: {
      ...rounded,
      color: button('textColor'),
      background: button('backgroundColor'),
      borderColor: button('borderColor'),
      '&:hover': { color: button('textColorHover') },
      '&:focus-visible': { outline: 'none', borderColor: button('borderColorFocused') },
      ['&:hover:not(:focus-visible)']: {
        background: button('backgroundColorHover'),
        borderColor: button('borderColorHover'),
      },
      ['&:hover:focus-visible']: {
        background: button('backgroundColorHover'),
        borderColor: button('borderColorFocused'),
      },
    },
    [`${panel} [name=close]`]: {
      top: '6px',
      right: '6px',
      padding: '0 6px',
      fontSize: '1rem',
      backgroundColor: cssVar('search-closeButton-backgroundColor'),
      color: cssVar('search-closeButton-textColor'),
      '&:hover': {
        borderRadius: '6px',
        color: cssVar('search-closeButton-textColorHover'),
        backgroundColor: cssVar('search-closeButton-backgroundColorHover'),
      },
    },
    ['.cm-search input']: {
      ...rounded,
      outline: 'none',
      color: cssVar('search-input-textColor'),
      background: cssVar('search-input-backgroundColor'),
      borderColor: cssVar('search-input-borderColor'),
      '&:focus-visible': { borderColor: cssVar('search-input-borderColorFocused') },
    },
  };
}

const ACTIVE_BORDER = 'var(--devr-elements-borderColorActive)';

function tooltips(): ThemeSpec {
  return {
    '.cm-tooltip': {
      background: cssVar('tooltip-backgroundColor'),
      border: ['1px', 'solid', 'transparent'].join(' '),
      borderColor: cssVar('tooltip-borderColor'),
      color: cssVar('tooltip-textColor'),
    },
    '.cm-tooltip-autocomplete > ul > li': { minHeight: '18px' },
    ['.cm-tooltip.cm-tooltip-autocomplete ul li[aria-selected]']: {
      background: cssVar('tooltip-backgroundColorSelected'),
      color: cssVar('tooltip-textColorSelected'),
    },

    // The "file is read-only" hint shown when typing into a locked file.
    ['.cm-tooltip.cm-readonly-tooltip']: {
      padding: '4px',
      whiteSpace: 'nowrap',
      borderColor: ACTIVE_BORDER,
      backgroundColor: 'var(--devr-elements-bg-depth-2)',
      '& .cm-tooltip-arrow:before': { borderTopColor: ACTIVE_BORDER },
      '& .cm-tooltip-arrow:after': { borderTopColor: 'transparent' },
    },
  };
}

export function editorStyles(sizes: EditorSizes = {}): ThemeSpec {
  return {
    '&': { fontSize: sizes.fontSize ?? DEFAULT_FONT_SIZE },
    ...surface(),
    ...selection(),
    ...gutters(sizes),
    ...searchPanel(),
    ...tooltips(),
  };
}
