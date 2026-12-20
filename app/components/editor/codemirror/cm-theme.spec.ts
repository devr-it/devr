import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { getTheme, reconfigureTheme } from './cm-theme';
import { editorStyles, type StyleSpec } from './cm-theme-styles';

function values(spec: StyleSpec): string[] {
  return Object.values(spec).flatMap((value) => (typeof value === 'object' ? values(value) : [String(value)]));
}

describe('editor styles', () => {
  it('uses 12px text and line numbers by default', () => {
    const styles = editorStyles();

    expect(styles['&']).toEqual({ fontSize: '12px' });
    expect((styles['.cm-gutter'] as StyleSpec)['&.cm-lineNumbers']).toMatchObject({ fontSize: '12px' });
  });

  it('sizes line numbers from the gutter size, then the text size', () => {
    const lineNumbers = (sizes: Parameters<typeof editorStyles>[0]) =>
      ((editorStyles(sizes)['.cm-gutter'] as StyleSpec)['&.cm-lineNumbers'] as StyleSpec).fontSize;

    expect(lineNumbers({ fontSize: '14px' })).toBe('14px');
    expect(lineNumbers({ fontSize: '14px', gutterFontSize: '11px' })).toBe('11px');
  });

  it('takes every colour from a theme variable, never a literal', () => {
    const colours = values(editorStyles()).filter((value) => /#[0-9a-f]{3,8}\b|rgb\(/i.test(value));

    expect(colours).toEqual([]);
  });

  it('keeps a visible selection opacity when the theme does not set one', () => {
    const focused = editorStyles()['&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground'];

    expect(focused).toMatchObject({ opacity: 'var(--cm-selection-backgroundOpacityFocused, 0.3)' });
  });
});

describe('editor theme', () => {
  it('switches the syntax palette between light and dark', () => {
    const state = EditorState.create({ extensions: getTheme('light') });

    expect(state.facet(EditorView.darkTheme)).toBe(false);

    const dark = state.update({ effects: reconfigureTheme('dark') }).state;

    expect(dark.facet(EditorView.darkTheme)).toBe(true);
  });
});
