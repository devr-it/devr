import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, render } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodeMirrorEditor, type EditorDocument } from './CodeMirrorEditor';
import { READ_ONLY_LOCKED, READ_ONLY_WHILE_GENERATING } from './editor-logic';
import { addLockedFile, clearCache } from '~/lib/persistence/file-locks';

vi.mock('./languages', () => ({ getLanguage: async () => undefined }));

/* jsdom has no layout; CodeMirror asks for rects and scrolls, so give it inert stand-ins. */
Range.prototype.getClientRects ??= () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();
Element.prototype.scrollTo ??= () => undefined;

type Props = Partial<ComponentProps<typeof CodeMirrorEditor>>;

const twoLines: EditorDocument = {
  filePath: '/home/project/a.ts',
  value: 'const a = 1;\nconst b = 2;',
  isBinary: false,
};

const oneLine: EditorDocument = { filePath: '/home/project/b.ts', value: 'export {};', isBinary: false };

/** Renders the editor (light theme unless told otherwise) and finds its live CodeMirror view. */
function mount(props: Props = {}) {
  const element = (next: Props) => <CodeMirrorEditor theme="light" {...next} />;
  const rendered = render(element(props));

  const view = () => {
    const host = rendered.container.querySelector<HTMLElement>('.cm-editor');
    const found = host && EditorView.findFromDOM(host);
    expect(found, 'editor view mounted').toBeTruthy();

    return found as EditorView;
  };

  return {
    view,
    text: () => view().state.doc.toString(),
    head: () => view().state.selection.main.head,
    rerender: (next: Props) => rendered.rerender(element(next)),
    container: rendered.container,
  };
}

function press(view: EditorView, init: KeyboardEventInit) {
  act(() => {
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }));
  });
}

const tooltipText = () => document.body.querySelector('.cm-readonly-tooltip')?.textContent;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  clearCache();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('CodeMirrorEditor', () => {
  it('reports typing only once the change debounce has passed', () => {
    const changed = vi.fn();
    const editor = mount({ doc: twoLines, onChange: changed, debounceChange: 50 });

    expect(editor.text()).toBe(twoLines.value);

    act(() => editor.view().dispatch({ changes: { from: 0, insert: '// hi\n' } }));
    expect(changed).toHaveBeenCalledTimes(0);

    act(() => vi.advanceTimersByTime(60));
    expect(changed.mock.calls.map(([update]) => update.content)).toEqual([`// hi\n${twoLines.value}`]);
  });

  it('applies outside rewrites silently', () => {
    const changed = vi.fn();
    const editor = mount({ doc: twoLines, onChange: changed });

    editor.rerender({ doc: { ...twoLines, value: 'rewritten' }, onChange: changed });
    act(() => vi.advanceTimersByTime(500));

    expect(editor.text()).toBe('rewritten');
    expect(changed).toHaveBeenCalledTimes(0);
  });

  it('remembers where the cursor was in each file', () => {
    const editor = mount({ doc: twoLines });
    act(() => editor.view().dispatch({ selection: EditorSelection.cursor(5) }));

    editor.rerender({ doc: oneLine });
    expect(editor.text()).toBe(oneLine.value);

    editor.rerender({ doc: twoLines });
    expect(editor.head()).toBe(5);
  });

  it('drops remembered cursors when its id changes', () => {
    const editor = mount({ id: 1, doc: twoLines });
    act(() => editor.view().dispatch({ selection: EditorSelection.cursor(5) }));

    editor.rerender({ id: 2, doc: twoLines });
    expect(editor.head()).toBe(0);
  });

  it('refuses typing while generation runs and explains why', () => {
    const editor = mount({ doc: twoLines, editable: false });
    expect(editor.view().state.readOnly).toBe(true);

    press(editor.view(), { key: 'x' });
    expect(tooltipText()).toBe(READ_ONLY_WHILE_GENERATING);

    editor.rerender({ doc: twoLines, editable: true });
    expect(editor.view().state.readOnly).toBe(false);
  });

  it('keeps locked files read-only regardless of editable', () => {
    addLockedFile('default', twoLines.filePath);

    const editor = mount({ doc: twoLines, editable: true });
    expect(editor.view().state.readOnly).toBe(true);

    press(editor.view(), { key: 'x' });
    expect(tooltipText()).toBe(READ_ONLY_LOCKED);
  });

  it('calls onSave for Ctrl/Cmd+S', () => {
    const saved = vi.fn();
    const editor = mount({ doc: twoLines, onSave: saved });

    press(editor.view(), { key: 's', ctrlKey: true });
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it('shows a notice for binary files and a blank editor with no file', () => {
    const editor = mount({ doc: { ...oneLine, isBinary: true } });
    expect(editor.container.textContent).toMatch(/cannot be displayed/i);

    editor.rerender({});
    expect(editor.text()).toBe('');
  });

  it('jumps to a requested line and column', () => {
    const editor = mount({ doc: twoLines });

    editor.rerender({ doc: { ...twoLines, scroll: { line: 1, column: 6 } } });
    expect(editor.head()).toBe(editor.view().state.doc.line(2).from + 6);
  });
});
