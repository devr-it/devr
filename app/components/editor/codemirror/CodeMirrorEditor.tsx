/*
 * The code editor: one CodeMirror view whose state is swapped per file, so each
 * file keeps its own undo history, cursor and scroll while the person moves
 * between them. The document prop is the source of truth; typing is reported
 * back through onChange (debounced), and a document that changes underneath
 * (the model writing the file) replaces the text without being echoed.
 */
import { Compartment, EditorSelection, type EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { memo, useEffect, useRef, useState } from 'react';
import { BinaryContent } from './BinaryContent';
import { createEnvMaskingExtension as envMasking } from './EnvMasking';
import { reconfigureTheme } from './cm-theme';
import { offsetForLine, planScroll, readOnlyReason } from './editor-logic';
import { createFileState, externalEdit, lockEditing, type EditorLook } from './editor-state';
import { getLanguage as loadGrammar } from './languages';
import { isFileLocked } from '~/lib/persistence/file-locks';
import type { Theme } from '~/types/theme';
import { classNames as cx } from '~/utils/classNames';
import { debounce as trailing } from '~/utils/debounce';
import { createScopedLogger, renderLogger } from '~/utils/logger';

const log = createScopedLogger('code-editor');

/* ----------------------------------------------------------------- contract */

/** Where to put the viewport: a 0-based line (and column) wins over pixel offsets. */
export type ScrollPosition = { top?: number; left?: number; line?: number; column?: number };

export type EditorDocument = {
  filePath: string;
  value: string;

  /** Binary files are not shown; a notice covers the editor instead. */
  isBinary: boolean;
  scroll?: ScrollPosition;
};

export type EditorSettings = EditorLook;

/** What onChange receives: the whole text and the selection after the edit or cursor move. */
export type EditorUpdate = { content: string; selection: EditorSelection };

/** Only the theme is required; everything else has a sensible default. */
type CodeMirrorEditorProps = Readonly<
  { theme: Theme } & Partial<{
    doc: EditorDocument;
    settings: EditorLook;
    className: string;

    /** Defaults to true; locked files and binary files are read-only regardless. */
    editable: boolean;

    /** Changing this forgets every file's undo history, cursor and scroll. */
    id: unknown;

    /** Move focus into the editor whenever another file is shown. */
    autoFocusOnDocumentChange: boolean;

    /** Quiet time in ms before onChange (default 150) and onScroll (default 100) fire. */
    debounceChange: number;
    debounceScroll: number;

    onChange(update: EditorUpdate): void;
    onScroll(position: ScrollPosition): void;
    onSave(): void;
  }>
>;

export type OnChangeCallback = NonNullable<CodeMirrorEditorProps['onChange']>;
export type OnScrollCallback = NonNullable<CodeMirrorEditorProps['onScroll']>;
export type OnSaveCallback = NonNullable<CodeMirrorEditorProps['onSave']>;

/* ---------------------------------------------------------------- scrolling */

/**
 * Bring a document's saved position back into view. A line request moves the
 * cursor there; pixel offsets scroll. With `resetIfUnset`, a document with no
 * saved position goes back to the top-left.
 */
function restorePosition(
  view: EditorView,
  scroll: ScrollPosition | undefined,
  options: { focus: boolean; resetIfUnset: boolean },
) {
  const plan = planScroll(scroll, view.state.doc.lines);

  if (plan.kind === 'out-of-range') {
    log.warn(`Line ${plan.line + 1} is past the end of a ${plan.lineCount}-line document`);
    return;
  }

  if (plan.kind === 'cursor') {
    const target = view.state.doc.line(plan.line + 1);
    const at = offsetForLine(target.from, target.length, plan.column);
    view.dispatch({ selection: EditorSelection.cursor(at), scrollIntoView: true });
    view.focus();

    return;
  }

  if (plan.kind === 'none' && !options.resetIfUnset) {
    return;
  }

  const top = plan.kind === 'offset' ? plan.top : 0;
  const left = plan.kind === 'offset' ? plan.left : 0;
  const scroller = view.scrollDOM;

  if (options.focus) {
    const willMove = scroller.scrollTop !== top || scroller.scrollLeft !== left;

    // Focusing first would scroll the cursor into view and fight the restore.
    if (willMove) {
      scroller.addEventListener('scroll', () => view.focus(), { once: true });
    } else {
      view.focus();
    }
  }

  scroller.scrollTo(left, top);
}

/* ---------------------------------------------------------------- component */

export const CodeMirrorEditor = memo((props: CodeMirrorEditorProps) => {
  renderLogger.trace('CodeMirrorEditor render');

  const { id, doc, theme, settings: look } = props;
  const editable = props.editable ?? true;
  const focusOnSwitch = props.autoFocusOnDocumentChange ?? false;

  const mount = useRef<HTMLDivElement | null>(null);
  const viewBox = useRef<EditorView | undefined>(undefined);

  // CodeMirror keeps callbacks across renders; they read the props through this.
  const current = useRef(props);
  current.current = props;

  // path -> the state last shown for it (history, selection, scroll survive file switches)
  const parked = useRef(new Map<string, EditorState>());

  // the path whose state is in the view; undefined when empty or binary
  const onScreen = useRef<string | undefined>(undefined);

  // bumped on each switch so a grammar or frame that arrives late for an older file is ignored
  const switchCount = useRef(0);

  const [grammar] = useState(() => new Compartment());

  // One view for the component's lifetime.
  useEffect(() => {
    const reportEdit = trailing(
      (update: EditorUpdate) => current.current.onChange?.(update),
      props.debounceChange ?? 150,
    );
    const reportScroll = trailing(
      (position: ScrollPosition) => current.current.onScroll?.(position),
      props.debounceScroll ?? 100,
    );

    const cm = new EditorView({
      parent: mount.current!,
      dispatchTransactions(batch, target) {
        const selectionBefore = target.state.selection;
        target.update(batch);

        const path = onScreen.current;

        if (path === undefined) {
          return;
        }

        parked.current.set(path, target.state);

        const typed = batch.some((transaction) => transaction.docChanged && !transaction.annotation(externalEdit));

        if (typed || !target.state.selection.eq(selectionBefore)) {
          reportEdit({ content: target.state.doc.toString(), selection: target.state.selection });
        }
      },
    });

    const scroller = cm.scrollDOM;
    const onUserScroll = () => reportScroll({ top: scroller.scrollTop, left: scroller.scrollLeft });

    scroller.addEventListener('scroll', onUserScroll);
    viewBox.current = cm;

    return () => {
      scroller.removeEventListener('scroll', onUserScroll);
      cm.destroy();
      viewBox.current = undefined;
      onScreen.current = undefined;
    };
  }, []);

  useEffect(() => {
    viewBox.current?.dispatch({ effects: reconfigureTheme(theme) });
  }, [theme]);

  // a new id means a different project: drop every parked state
  useEffect(() => {
    parked.current = new Map();
    onScreen.current = undefined;
  }, [id]);

  // a fresh scroll request for the file already on screen (a search hit, say)
  const scrollKey = [doc?.scroll?.line, doc?.scroll?.column, doc?.scroll?.top, doc?.scroll?.left];

  useEffect(() => {
    const view = viewBox.current;

    if (view && doc && !doc.isBinary && onScreen.current === doc.filePath) {
      restorePosition(view, doc.scroll, { focus: false, resetIfUnset: false });
    }
  }, scrollKey);

  // Put the document on screen: switch states, take in outside edits, set read-only and grammar.
  useEffect(() => {
    const view = viewBox.current;

    if (!view) {
      return;
    }

    const save = () => current.current.onSave?.();

    if (!doc || doc.isBinary) {
      switchCount.current += 1;
      onScreen.current = undefined;

      // a binary file keeps whatever is underneath; the notice covers it
      if (!doc) {
        view.setState(createFileState({ text: '', theme, look, grammar, masking: [], save }));
        view.scrollDOM.scrollTo({ top: 0, left: 0 });
      }

      return;
    }

    const path = doc.filePath;

    if (!path) {
      log.warn('Asked to show a document without a file path');
    }

    const remembered = parked.current.get(path);

    const fileState =
      remembered ??
      createFileState({
        text: doc.value,
        theme,
        look,
        grammar,
        masking: envMasking(() => current.current.doc?.filePath),
        save,
      });

    if (!remembered) {
      parked.current.set(path, fileState);
    }

    const switched = !remembered || onScreen.current !== path;

    if (switched) {
      switchCount.current += 1;
      view.setState(fileState);
      onScreen.current = path;
    }

    const shown = view.state.doc;
    const replaced = shown.toString() !== doc.value;

    if (replaced) {
      view.dispatch({
        changes: { from: 0, to: shown.length, insert: doc.value },
        selection: EditorSelection.cursor(0),
        annotations: externalEdit.of(true),
      });
    }

    const reason = readOnlyReason({ editable, isBinary: false, locked: isFileLocked(path).locked });
    const lock = lockEditing.of(reason);
    view.dispatch({ effects: switched ? [lock, reconfigureTheme(theme)] : lock });

    if (!switched && !replaced) {
      return;
    }

    const ticket = switchCount.current;
    const stillShowing = () => viewBox.current === view && switchCount.current === ticket;

    if (switched) {
      loadGrammar(path)
        .then((support) => {
          if (support && stillShowing()) {
            view.dispatch({ effects: grammar.reconfigure(support) });
          }
        })
        .catch((error) => log.error('Could not load language support', error));
    }

    const wanted = doc.scroll;
    const focus = focusOnSwitch && reason === null;

    const restoreAfterLayout = () => stillShowing() && restorePosition(view, wanted, { focus, resetIfUnset: true });
    requestAnimationFrame(restoreAfterLayout);
  }, [id, doc?.value, doc?.filePath, doc?.isBinary, editable, focusOnSwitch]);

  return (
    <div className={cx('relative h-full', props.className)}>
      {doc?.isBinary ? <BinaryContent /> : null}
      <div ref={mount} className="h-full overflow-hidden" />
    </div>
  );
});
