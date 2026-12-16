/*
 * Everything one file's CodeMirror state is made of: the extension stack, the
 * read-only machinery (why a file can't be typed in, and the bubble that says so)
 * and the annotation that tells prop-driven edits from the person's own.
 */
import * as completion from '@codemirror/autocomplete';
import * as commands from '@codemirror/commands';
import * as lang from '@codemirror/language';
import { searchKeymap as findKeys } from '@codemirror/search';
import { Annotation, EditorState, StateEffect, StateField, type Extension } from '@codemirror/state';
import * as cmView from '@codemirror/view';
import { getTheme } from './cm-theme';
import { showsReadOnlyNotice } from './editor-logic';
import { indentKeyBinding } from './indent';
import type { Theme } from '~/types/theme';

export type EditorLook = Readonly<{ fontSize?: string; gutterFontSize?: string; tabSize?: number }>;

/* -------------------------------------------------------------- read-only */

/** Carries the message explaining why typing is blocked, or null to allow it again. */
export const lockEditing = StateEffect.define<string | null>();

/** The current read-only message; a non-null value turns on `EditorState.readOnly`. */
export const lockReason = StateField.define<string | null>({
  create: () => null,
  update: (current, transaction) =>
    transaction.effects.reduce<string | null>(
      (value, effect) => (effect.is(lockEditing) ? effect.value : value),
      current,
    ),
  provide: (field) => EditorState.readOnly.from(field, (message) => message !== null),
});

/** true pops the read-only bubble at the cursor; any later transaction without it hides it. */
export const flashLockNotice = StateEffect.define<boolean>();

const lockNotice = StateField.define<readonly cmView.Tooltip[]>({
  create: () => [],
  update(_previous, transaction) {
    const message = transaction.state.field(lockReason);
    const wanted = transaction.effects.some((effect) => effect.is(flashLockNotice) && effect.value);

    if (message === null || !wanted) {
      return [];
    }

    const carets = transaction.state.selection.ranges.filter((range) => range.empty);

    return carets.map((caret): cmView.Tooltip => ({
      pos: caret.head,
      above: true,
      arrow: true,
      strictSide: true,
      create() {
        const bubble = document.createElement('div');
        bubble.className = 'cm-readonly-tooltip';
        bubble.textContent = message;

        return { dom: bubble };
      },
    }));
  },
  provide: (field) => cmView.showTooltip.computeN([field], (state) => state.field(field)),
});

/** Swallows keys in a read-only file and, for typing keys, shows why nothing happened. */
const explainBlockedKeys = cmView.EditorView.domEventHandlers({
  keydown(event, view) {
    if (!view.state.readOnly) {
      return false;
    }

    view.dispatch({ effects: flashLockNotice.of(showsReadOnlyNotice(event.key)) });

    return true;
  },
});

/** The read-only pieces alone (the full stack needs a DOM; these do not). */
export const lockExtensions: Extension = [lockReason, lockNotice];

/* ------------------------------------------------------------- provenance */

/** Set on transactions that load the document prop, so they are not reported back as edits. */
export const externalEdit = Annotation.define<boolean>();

/* -------------------------------------------------------------- the stack */

export interface FileStateInput {
  text: string;
  theme: Theme;
  look?: EditorLook;

  /** Shared compartment the component reconfigures once the grammar has loaded. */
  grammar: { of(extension: Extension): Extension };

  /** Hides `.env` values; empty for the placeholder state. */
  masking: Extension;
  save(): void;
}

function foldArrow(open: boolean): HTMLElement {
  const arrow = document.createElement('div');
  arrow.className = ['fold-icon', open ? 'i-ph-caret-down-bold' : 'i-ph-caret-right-bold'].join(' ');

  return arrow;
}

/* Tooltips live on <body> so they are not clipped by the editor; leave room above for the bubble. */
const floatingTooltips = () =>
  cmView.tooltips({
    parent: document.body,
    position: 'absolute',
    tooltipSpace(view) {
      const { top, left, bottom, right } = view.dom.getBoundingClientRect();
      return { top: top - 50, left, bottom, right: right + 10 };
    },
  });

function keyBindings(save: () => void): Extension {
  const saveBinding: cmView.KeyBinding = {
    key: 'Mod-s',
    preventDefault: true,
    run() {
      save();
      return true;
    },
  };

  return cmView.keymap.of([
    saveBinding,
    { key: 'Tab', run: completion.acceptCompletion },
    indentKeyBinding,
    ...commands.defaultKeymap,
    ...commands.historyKeymap,
    ...findKeys,
  ]);
}

/** A fresh state for one file: its own undo history, selection and scroll. */
export function createFileState(input: FileStateInput): EditorState {
  const typing: Extension = [
    commands.history(),
    lang.indentUnit.of('\t'),
    EditorState.tabSize.of(input.look?.tabSize ?? 2),
    lang.indentOnInput(),
    completion.autocompletion({ closeOnBlur: false }),
    completion.closeBrackets(),
    lang.bracketMatching(),
  ];

  const chrome: Extension = [
    floatingTooltips(),
    cmView.lineNumbers(),
    lang.foldGutter({ markerDOM: foldArrow }),
    cmView.highlightActiveLineGutter(),
    cmView.highlightActiveLine(),
    cmView.drawSelection(),
    cmView.dropCursor(),
    cmView.scrollPastEnd(),
  ];

  return EditorState.create({
    doc: input.text,
    extensions: [
      lockExtensions,
      explainBlockedKeys,
      keyBindings(input.save),
      getTheme(input.theme, input.look),
      input.grammar.of([]),
      input.masking,
      typing,
      chrome,
    ],
  });
}
