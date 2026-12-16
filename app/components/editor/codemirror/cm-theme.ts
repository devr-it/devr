import { Compartment, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { vscodeDark, vscodeLight } from '@uiw/codemirror-theme-vscode';
import { editorStyles, type EditorSizes } from './cm-theme-styles';
import { getThemeMode, type Theme } from '~/types/theme';

/*
 * Editor look = fixed chrome (sizes from the person's settings, colours from
 * the --cm-* variables) + a swappable syntax palette. The palette sits in its
 * own compartment so a light/dark switch replaces just that slot instead of
 * rebuilding the editor state.
 */

const SYNTAX_BY_MODE = { light: vscodeLight, dark: vscodeDark } as const;

const paletteSlot = new Compartment();

const paletteFor = (theme: Theme): Extension => SYNTAX_BY_MODE[getThemeMode(theme)];

/** Every theme extension a fresh editor state needs. */
export function getTheme(theme: Theme, sizes: EditorSizes = {}): Extension {
  const chrome = EditorView.theme(editorStyles(sizes));

  return [chrome, paletteSlot.of(paletteFor(theme))];
}

/** The effect that moves a live editor to the palette for `theme`. */
export const reconfigureTheme = (theme: Theme) => paletteSlot.reconfigure(paletteFor(theme));
