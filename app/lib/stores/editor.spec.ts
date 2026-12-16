import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { EditorStore } from './editor';
import type { FileMap, FilesStore } from './files';

const APP = '/home/project/src/App.tsx';
const STYLES = '/home/project/src/styles.css';

const text = (content: string, extra: { isLocked?: boolean } = {}) => ({
  type: 'file' as const,
  content,
  isBinary: false,
  ...extra,
});

function editorFor(files: FileMap) {
  const lookup = { current: files };
  const store = { getFile: (path: string) => lookup.current[path] } as unknown as FilesStore;
  const editor = new EditorStore(store);
  editor.setDocuments(files);

  // The document the editor pane is showing right now.
  const shown = () => editor.currentDocument.get();

  return { editor, lookup, shown };
}

describe('EditorStore documents', () => {
  it('opens a document for every file and none for folders', () => {
    const { editor } = editorFor({ [APP]: text('app'), '/home/project/src': { type: 'folder' } });

    expect(Object.keys(editor.documents.get())).toEqual([APP]);
    expect(editor.documents.get()[APP]).toEqual({ filePath: APP, value: 'app', isBinary: false, scroll: undefined });
  });

  it('follows the binary flag when a file changes kind but not content', () => {
    fc.assert(
      fc.property(fc.string(), fc.boolean(), (content, binary) => {
        const { editor, shown } = editorFor({});
        editor.setSelectedFile(APP);

        for (const isBinary of [binary, !binary, binary]) {
          editor.setDocuments({ [APP]: { type: 'file', content, isBinary } });
          expect(shown()).toMatchObject({ filePath: APP, value: content, isBinary });
        }
      }),
    );
  });

  it('keeps a draft, its scroll and the same object when another file changes', () => {
    const files = { [APP]: text('saved'), [STYLES]: text('a {}') };
    const { editor, shown } = editorFor(files);
    editor.setSelectedFile(APP);
    editor.updateFile(APP, 'draft');
    editor.updateScrollPosition(APP, { top: 120, left: 4 });

    const draft = shown();
    const listener = vi.fn();
    const stop = editor.currentDocument.listen(listener);

    editor.setDocuments({ ...files, [STYLES]: text('b {}') });

    expect(editor.documents.get()[STYLES].value).toBe('b {}');
    expect(shown()).toBe(draft);
    expect(draft).toMatchObject({ value: 'draft', scroll: { top: 120, left: 4 } });
    expect(listener).not.toHaveBeenCalled();
    stop();
  });

  it('does not touch the store when only a lock changes', () => {
    const files = { [APP]: text('saved') };
    const { editor } = editorFor(files);
    const before = editor.documents.get();

    editor.setDocuments({ [APP]: text('saved', { isLocked: true }) });
    expect(editor.documents.get()).toBe(before);
  });

  it('replaces a draft when the saved file changes, keeping the scroll', () => {
    const { editor } = editorFor({ [APP]: text('one') });
    editor.updateFile(APP, 'draft');
    editor.updateScrollPosition(APP, { top: 9, left: 0 });

    editor.setDocuments({ [APP]: text('two') });
    expect(editor.documents.get()[APP]).toMatchObject({ value: 'two', scroll: { top: 9, left: 0 } });
  });

  it('drops documents for removed files and starts fresh after a reset', () => {
    const files = { [APP]: text('app'), [STYLES]: text('css') };
    const { editor } = editorFor(files);
    editor.updateFile(APP, 'draft');

    editor.setDocuments({ [APP]: text('app') });
    expect(editor.documents.get()).not.toHaveProperty(STYLES);
    expect(editor.documents.get()[APP].value).toBe('draft');

    editor.setDocuments({});
    editor.setDocuments(files);
    expect(editor.documents.get()[APP].value).toBe('app');
  });

  it('ignores the same file map passed twice', () => {
    const files = { [APP]: text('app') };
    const { editor } = editorFor(files);
    editor.updateFile(APP, 'draft');

    editor.setDocuments(files);
    expect(editor.documents.get()[APP].value).toBe('draft');
  });
});

describe('EditorStore edits', () => {
  it('refuses to edit a locked file', () => {
    const { editor, lookup } = editorFor({ [APP]: text('app') });
    lookup.current = { [APP]: text('app', { isLocked: true }) };

    editor.updateFile(APP, 'changed');
    expect(editor.documents.get()[APP].value).toBe('app');
  });

  it('ignores edits and scrolls for files that are not open', () => {
    const { editor } = editorFor({});

    editor.updateFile(APP, 'x');
    editor.updateScrollPosition(APP, { top: 1, left: 1 });
    expect(editor.documents.get()).toEqual({});
  });

  it('shows the selected document and nothing when none is selected', () => {
    const { editor, shown } = editorFor({ [APP]: text('app') });

    expect(shown()).toBeUndefined();
    editor.setSelectedFile(APP);
    expect(shown()?.value).toBe('app');
    editor.setSelectedFile(undefined);
    expect(shown()).toBeUndefined();
  });
});
