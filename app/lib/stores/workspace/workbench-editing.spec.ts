import * as nano from 'nanostores';
import { vi, it, expect, describe, afterEach, beforeEach, type Mock } from 'vitest';
import * as wb from './workbench';
import type * as Parser from '~/lib/runtime/transcript/markup-decoder';

/*
 * Editing flows of WorkbenchStore over an in-memory files store and editor:
 * unsaved tracking, saves, deletes and file actions written by the model.
 */

type Item = { type: 'file'; content: string; isBinary: boolean; isLocked?: boolean } | { type: 'folder' };

type MemoryFiles = {
  files: nano.MapStore<Record<string, Item>>;
  saveFile: Mock<(target: string, text: string) => Promise<void>>;
  isFileLocked: Mock<(target: string) => { locked: boolean }>;
  resetFileModifications: Mock<() => void>;
};

type MemoryEditor = { documents: nano.MapStore<Record<string, { filePath: string; value: string }>> };

const made = vi.hoisted(() => ({ files: [] as unknown[], editors: [] as unknown[] }));

vi.mock('~/lib/stores/conversation/active-chat', async () => {
  const stores = await import('nanostores');
  return { description: stores.atom<string | undefined>('demo') };
});

vi.mock('~/lib/project-runtime', () => {
  const runtime = { workdir: '/home/project' };
  return { projectRuntime: Promise.resolve(runtime), projectRuntimeState: { loaded: false } };
});

vi.mock('./files', async () => {
  const stores = await import('nanostores');

  class MemoryFilesStore {
    files = stores.map<Record<string, Item>>({});
    filesCount = 0;

    constructor() {
      made.files.push(this);
    }

    getFile = (target: string) => {
      const item = this.files.get()[target];
      return item?.type === 'file' ? item : undefined;
    };

    #put = (target: string, text: string) =>
      this.files.setKey(target, { type: 'file', content: text, isBinary: false });

    saveFile = vi.fn(async (target: string, text: string) => this.#put(target, text));
    createFile = vi.fn(async (target: string, text: string) => {
      this.#put(target, text);
      return true;
    });
    deleteFile = vi.fn(async (target: string) => {
      const { [target]: _gone, ...rest } = this.files.get();
      this.files.set(rest);

      return true;
    });
    deleteFolder = vi.fn(async (folder: string) => {
      const kept = Object.entries(this.files.get()).filter(([key]) => !key.startsWith(`${folder}/`));
      this.files.set(Object.fromEntries(kept));

      return true;
    });
    isFileLocked = vi.fn((_target: string) => ({ locked: false }));
    resetFileModifications = vi.fn();
    reset = vi.fn(async (_opts?: unknown) => undefined);
  }

  return { FilesStore: MemoryFilesStore };
});

vi.mock('./editor', async () => {
  const stores = await import('nanostores');

  class MemoryEditorStore {
    documents = stores.map<Record<string, { filePath: string; value: string }>>({});
    selectedFile = stores.atom<string | undefined>(undefined);
    currentDocument = stores.computed([this.documents, this.selectedFile], (all, open) =>
      open === undefined ? undefined : all[open],
    );

    constructor() {
      made.editors.push(this);
    }

    setSelectedFile = (next: string | undefined) => this.selectedFile.set(next);
    setDocuments = vi.fn((_entries: unknown) => undefined);
    updateFile = (target: string, value: string) => {
      if (this.documents.get()[target] !== undefined) {
        this.documents.setKey(target, { filePath: target, value });
      }
    };
    updateScrollPosition = vi.fn((_target: string, _pos: unknown) => undefined);
  }

  return { EditorStore: MemoryEditorStore };
});

vi.mock('~/lib/stores/preview/previews', async () => {
  const stores = await import('nanostores');

  class NoPreviews {
    previews = stores.atom([]);
    reset = vi.fn();
  }

  return { PreviewsStore: NoPreviews };
});

vi.mock('~/lib/stores/terminal/terminal', async () => {
  const stores = await import('nanostores');

  class NoTerminals {
    devrTerminal = { executionState: stores.atom(undefined), stop: vi.fn(async (_id: string) => undefined) };
  }

  return { TerminalStore: NoTerminals };
});

const ROOT = '/home/project';
const OPEN = `${ROOT}/web/Page.jsx`;
const plain = (content: string) => ({ type: 'file' as const, content, isBinary: false });

function setUp(initial = 'on disk') {
  const bench = new wb.WorkbenchStore();
  const files = made.files.at(-1) as MemoryFiles;
  const editor = made.editors.at(-1) as MemoryEditor;

  bench.files.set({ [OPEN]: plain(initial) } as never);
  bench.setSelectedFile(OPEN);

  return { bench, files, editor };
}

/** Puts an artifact with a scripted runner into the store and builds a file action for it. */
function scriptedFileAction(bench: wb.WorkbenchStore, filePath: string, content: string) {
  const action = { type: 'file' as const, filePath, content };
  const runAction = vi.fn(async (..._args: unknown[]) => undefined);
  const runner = { actions: nano.map({ write: action }), runAction, abortAllActions: vi.fn() };

  bench.artifacts.setKey('art', { id: 'art', title: 'art', closed: false, runner } as unknown as wb.ArtifactState);

  const data = { artifactId: 'art', messageId: 'msg', actionId: 'write', action } as Parser.ActionCallbackData;

  return { runAction, data };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('editing the open document', () => {
  let ctx: ReturnType<typeof setUp>;

  beforeEach(() => {
    ctx = setUp();
  });

  it('opens the first file in the map when no document is open', () => {
    const { bench } = ctx;
    bench.setSelectedFile(undefined);

    bench.setDocuments({ [`${ROOT}/web`]: { type: 'folder' }, [OPEN]: plain('') });

    expect(bench.selectedFile.get()).toBe(OPEN);
  });

  it('keeps the current selection when a document is already open', () => {
    const { bench, editor } = ctx;
    editor.documents.setKey(OPEN, { filePath: OPEN, value: 'on disk' });

    bench.setDocuments({ [`${ROOT}/other.jsx`]: plain('o'), [OPEN]: plain('on disk') });

    expect(bench.selectedFile.get()).toBe(OPEN);
  });

  it('marks the document unsaved while it differs from disk, and saving clears the mark', async () => {
    const { bench, editor } = ctx;
    editor.documents.setKey(OPEN, { filePath: OPEN, value: 'on disk' });

    bench.setCurrentDocumentContent('typed');
    expect(Array.from(bench.unsavedFiles.get())).toEqual([OPEN]);

    bench.setCurrentDocumentContent('on disk');
    expect(bench.unsavedFiles.get().size).toBe(0);

    bench.setCurrentDocumentContent('typed twice');
    await bench.saveCurrentDocument();

    expect(bench.files.get()[OPEN]).toMatchObject({ content: 'typed twice' });
    expect(bench.unsavedFiles.get().size).toBe(0);
  });

  it('resetCurrentDocument throws edits away', () => {
    const { bench, editor } = ctx;
    editor.documents.setKey(OPEN, { filePath: OPEN, value: 'on disk' });

    bench.setCurrentDocumentContent('scribble');
    bench.resetCurrentDocument();

    expect(editor.documents.get()[OPEN]?.value).toBe('on disk');
    expect(bench.unsavedFiles.get().size).toBe(0);
  });

  it('saveFileContent refuses binaries and locked files, and creates missing files', async () => {
    const { bench, files } = ctx;
    bench.files.setKey(`${ROOT}/photo.jpg`, { type: 'file', content: '', isBinary: true } as never);
    await expect(bench.saveFileContent(`${ROOT}/photo.jpg`, 'text')).rejects.toThrow(/binary/);

    files.isFileLocked.mockReturnValueOnce({ locked: true });
    await expect(bench.saveFileContent(OPEN, 'text')).rejects.toThrow(/locked/);

    expect(await bench.saveFileContent(`${ROOT}/added.js`, 'a')).toBe(true);
    expect(bench.selectedFile.get()).toBe(`${ROOT}/added.js`);
  });

  it('deleting the open folder or file moves the selection and clears unsaved marks', async () => {
    const { bench, editor } = ctx;
    const other = `${ROOT}/side.js`;
    bench.files.setKey(other, plain('') as never);
    bench.unsavedFiles.set(new Set([OPEN, other]));
    editor.documents.setKey(OPEN, { filePath: OPEN, value: 'on disk' });
    editor.documents.setKey(other, { filePath: other, value: '' });

    await bench.deleteFolder(`${ROOT}/web`);

    expect(bench.selectedFile.get()).toBe(other);
    expect(Array.from(bench.unsavedFiles.get())).toEqual([other]);

    await bench.deleteFile(other);
    expect(bench.selectedFile.get()).toBeUndefined();
    expect(bench.unsavedFiles.get().size).toBe(0);
  });
});

describe('file actions from the model', () => {
  it('writes the final version, shows it in the code tab and clears change baselines', async () => {
    const { bench, files } = setUp();
    bench.selectWorkbenchView('preview');

    const { runAction, data } = scriptedFileAction(bench, 'web/Fresh.jsx', 'export const fresh = true');
    bench.runAction(data);
    await bench.waitForFileActions();

    expect(bench.selectedFile.get()).toBe(`${ROOT}/web/Fresh.jsx`);
    expect(bench.currentView.get()).toBe('code');
    expect(bench.files.get()[`${ROOT}/web/Fresh.jsx`]).toMatchObject({ content: 'export const fresh = true' });
    expect(runAction.mock.calls.length).toBeGreaterThan(0);
    expect(files.resetFileModifications).toHaveBeenCalled();
  });

  it('streams merge into one run, and samples pending at a reset are dropped', async () => {
    vi.useFakeTimers();

    const { bench } = setUp();
    const { runAction, data } = scriptedFileAction(bench, 'web/Page.jsx', 'draft 1');

    bench.runAction(data, true);
    bench.runAction({ ...data, action: { ...data.action, content: 'draft 2' } } as Parser.ActionCallbackData, true);
    await vi.advanceTimersByTimeAsync(150);
    expect(runAction).toHaveBeenCalledTimes(1);

    bench.runAction(data, true);
    await bench.resetWorkbench();
    await vi.advanceTimersByTimeAsync(250);
    expect(runAction).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite a locked file; the runner still gets the action', async () => {
    const { bench, files } = setUp();
    files.files.setKey(`${ROOT}/web/Frozen.js`, plain('original'));
    files.isFileLocked.mockImplementation(() => ({ locked: true }));

    const { runAction, data } = scriptedFileAction(bench, 'web/Frozen.js', 'replacement');
    await bench._runAction(data);

    expect(bench.files.get()[`${ROOT}/web/Frozen.js`]).toMatchObject({ content: 'original' });
    expect(files.saveFile).not.toHaveBeenCalled();
    expect(runAction).toHaveBeenCalledTimes(1);
  });

  it('rejects a file action whose path escapes the project', async () => {
    const { bench } = setUp();
    const { data } = scriptedFileAction(bench, '../../../var/secret', 'x');

    await expect(bench._runAction(data)).rejects.toThrow(/leaves the project folder/);
  });

  it('only alerts for live messages and keeps the first title of a repeated artifact', () => {
    const { bench } = setUp();
    bench.setReloadedMessages(['from-history']);
    bench.addArtifact({ messageId: 'from-history', id: 'h1', title: 'Restored' });
    bench.addArtifact({ messageId: 'live', id: 'l1', title: 'Live' });
    bench.addArtifact({ messageId: 'live', id: 'l1', title: 'Live again' });

    const alert = { type: 'preview' as const, title: 'x', description: 'y', content: 'z' };
    bench.artifacts.get().h1.runner.onAlert?.(alert);
    expect(bench.actionAlert.get()).toBeUndefined();

    bench.artifacts.get().l1.runner.onAlert?.(alert);
    expect(bench.actionAlert.get()).toBe(alert);
    expect(bench.artifactIdList).toEqual(['h1', 'l1']);
    expect(bench.firstArtifact?.title).toBe('Restored');

    bench.updateArtifact({ messageId: 'live', id: 'l1', title: '', artifactId: 'l1' }, { closed: true });
    expect(bench.artifacts.get().l1).toMatchObject({ title: 'Live', closed: true });
  });
});
