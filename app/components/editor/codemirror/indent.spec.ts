import { indentUnit } from '@codemirror/language';
import { EditorSelection, EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { indentTransaction } from './indent';

function tab(doc: string, selection: EditorSelection) {
  const state = EditorState.create({ doc, selection, extensions: indentUnit.of('  ') });
  const next = indentTransaction(state).state;

  return { text: next.doc.toString(), main: next.selection.main };
}

describe('indentTransaction', () => {
  it('inserts one unit at the cursor', () => {
    const { text, main } = tab('ab', EditorSelection.single(1));

    expect(text).toBe('a  b');
    expect(main.head).toBe(3);
  });

  it('replaces a selection that stays on one line', () => {
    expect(tab('hello', EditorSelection.single(1, 4)).text).toBe('h  o');
  });

  it('indents every line a multi-line selection touches', () => {
    expect(tab('one\ntwo\nthree', EditorSelection.single(1, 5)).text).toBe('  one\n  two\nthree');
  });

  it('skips a last line the selection only reaches the start of', () => {
    expect(tab('one\ntwo\nthree', EditorSelection.single(0, 8)).text).toBe('  one\n  two\nthree');
  });
});
