import * as nano from 'nanostores';
import type { MapStore, WritableAtom } from 'nanostores';
import type { FileMap as ProjectFiles, FilesStore as ProjectFilesStore } from './files';
import type * as Editor from '~/components/editor/codemirror/CodeMirrorEditor';
import { createScopedLogger as scopedLogger } from '~/utils/logger';

type EditorDocument = Editor.EditorDocument;

/*
 * The documents open in the code editor: one per project file, holding the
 * text being edited (which may run ahead of the saved file), its scroll
 * position, and which one is selected.
 */

/** Open documents by absolute file path. */
export type EditorDocuments = { [path: string]: EditorDocument };

type FileEntry = ProjectFiles[string];

const log = scopedLogger('EditorStore');

/* Kept across hot reloads in development so open documents survive a code edit. */
const hot = import.meta.hot?.data as
  { documents?: MapStore<EditorDocuments>; selectedFile?: WritableAtom<string | undefined> } | undefined;

/** Same saved text and kind of file, whether or not it is the same object. */
function sameSavedFile(a: FileEntry, b: FileEntry): boolean {
  if (a === b) {
    return true;
  }

  return a?.type === 'file' && b?.type === 'file' && a.content === b.content && a.isBinary === b.isBinary;
}

/**
 * Whether an open document still fits its file after the project changed.
 * It does when the saved file did not change (so a draft survives) or when
 * the document already shows exactly what was saved.
 */
function documentStillFits(document: EditorDocument, before: FileEntry, after: FileEntry & { type: 'file' }) {
  return sameSavedFile(before, after) || (document.value === after.content && document.isBinary === after.isBinary);
}

export class EditorStore {
  #files: ProjectFilesStore;

  /** The file map the documents were last built from. */
  #lastFiles: ProjectFiles = {};

  /** Path of the document on screen, if any. */
  selectedFile: WritableAtom<string | undefined> = hot?.selectedFile ?? nano.atom<string | undefined>();

  documents: MapStore<EditorDocuments> = hot?.documents ?? nano.map<EditorDocuments>({});

  currentDocument = nano.computed([this.documents, this.selectedFile], (open, path) => (path ? open[path] : undefined));

  constructor(files: ProjectFilesStore) {
    this.#files = files;

    if (import.meta.hot) {
      Object.assign(import.meta.hot.data, { documents: this.documents, selectedFile: this.selectedFile });
    }
  }

  /**
   * Rebuilds the documents from the project's files. A document whose file is
   * unchanged is kept as the same object, draft and all, so nothing listening
   * to it re-renders; the store only changes when some document does.
   */
  setDocuments(files: ProjectFiles): void {
    const before = this.#lastFiles;

    if (files === before) {
      return;
    }

    this.#lastFiles = files;

    const open = this.documents.get();
    const next: EditorDocuments = {};

    let replaced = false;

    for (const [path, file] of Object.entries(files)) {
      if (!file || file.type === 'folder') {
        continue;
      }

      const existing = open[path];

      if (existing && documentStillFits(existing, before[path], file)) {
        next[path] = existing;
        continue;
      }

      replaced = true;
      next[path] = { filePath: path, value: file.content, isBinary: file.isBinary, scroll: existing?.scroll };
    }

    if (replaced || Object.keys(next).length !== Object.keys(open).length) {
      this.documents.set(next);
    }
  }

  setSelectedFile(path?: string): void {
    this.selectedFile.set(path);
  }

  /** Remembers where an open document was scrolled to. */
  updateScrollPosition(path: string, scroll: Editor.ScrollPosition): void {
    const open = this.documents.get()[path];

    if (!open) {
      return;
    }

    this.documents.setKey(path, { ...open, scroll });
  }

  /** Changes the draft of an open document. Locked files are left as they are. */
  updateFile(path: string, value: string): void {
    const open = this.documents.get()[path];

    if (!open || open.value === value) {
      return;
    }

    if (this.#files.getFile(path)?.isLocked) {
      log.warn(`Refused an edit to a locked file: ${path}`);
      return;
    }

    this.documents.setKey(path, { ...open, value });
  }
}
