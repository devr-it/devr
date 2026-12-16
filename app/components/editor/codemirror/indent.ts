import { indentLess } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { EditorSelection, type ChangeSpec, type EditorState, type SelectionRange } from '@codemirror/state';
import type { EditorView, KeyBinding } from '@codemirror/view';

/*
 * Tab inserts one indent unit: at the cursor, in place of a selection that
 * stays on one line, or at the start of every line a wider selection touches.
 * Shift+Tab uses CodeMirror's own outdent.
 */

function insertionsFor(state: EditorState, range: SelectionRange, unit: string): ChangeSpec[] {
  const first = state.doc.lineAt(range.from);

  if (range.empty) {
    return [{ from: range.from, insert: unit }];
  }

  if (range.to <= first.to) {
    return [{ from: range.from, to: range.to, insert: unit }];
  }

  const edits: ChangeSpec[] = [];

  for (let line = first; ; line = state.doc.line(line.number + 1)) {
    if (range.to > line.from) {
      edits.push({ from: line.from, insert: unit });
    }

    if (line.to >= range.to || line.number === state.doc.lines) {
      return edits;
    }
  }
}

/** Builds the transaction Tab applies; exported for tests. */
export function indentTransaction(state: EditorState) {
  const unit = state.facet(indentUnit);

  return state.update(
    state.changeByRange((range) => {
      const changes = insertionsFor(state, range, unit);
      const mapped = state.changes(changes);

      return {
        changes,
        range: EditorSelection.range(mapped.mapPos(range.anchor, 1), mapped.mapPos(range.head, 1)),
      };
    }),
    { userEvent: 'input.indent' },
  );
}

function indentMore(view: EditorView): boolean {
  if (view.state.readOnly) {
    return false;
  }

  view.dispatch(indentTransaction(view.state));

  return true;
}

export const indentKeyBinding: KeyBinding = { key: 'Tab', run: indentMore, shift: indentLess };
