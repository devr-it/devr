import { atom, computed, map, type MapStore, type WritableAtom } from 'nanostores';
import type { EditorDocument, ScrollPosition } from '~/components/editor/codemirror/CodeMirrorEditor';
import type { FileMap } from '~/lib/common/file-tree';
import { createScopedLogger } from '~/utils/logger';

export type EditorDocuments = Record<string, EditorDocument>;
type Locks = { getFile(path: string): { isLocked?: boolean } | undefined };

const log = createScopedLogger('EditorStore');

export class EditorStore {
  readonly selectedFile: WritableAtom<string | undefined> =
    import.meta.hot?.data.selectedFile ?? atom<string | undefined>();
  readonly documents: MapStore<EditorDocuments> = import.meta.hot?.data.documents ?? map<EditorDocuments>({});
  readonly currentDocument = computed([this.selectedFile, this.documents], (id, docs) => (id ? docs[id] : undefined));
  #baseline: FileMap = {};
  constructor(private readonly _locks: Locks) {
    if (import.meta.hot) {
      Object.assign(import.meta.hot.data, { selectedFile: this.selectedFile, documents: this.documents });
    }
  }
  setDocuments(files: FileMap) {
    if (files === this.#baseline) {
      return;
    }

    const previous = this.documents.get();
    const next: EditorDocuments = Object.create(null);

    let unchanged = true;

    for (const [key, file] of Object.entries(files)) {
      if (file?.type !== 'file') {
        continue;
      }

      const saved = this.#baseline[key];
      const draft = previous[key];
      const sameSource = saved?.type === 'file' && saved.content === file.content && saved.isBinary === file.isBinary;

      if (draft && (sameSource || (file.content === draft.value && file.isBinary === draft.isBinary))) {
        next[key] = draft;
      } else {
        unchanged = false;
        next[key] = { filePath: key, isBinary: file.isBinary, value: file.content, scroll: draft?.scroll };
      }
    }
    this.#baseline = files;

    if (!unchanged || Object.keys(previous).length !== Object.keys(next).length) {
      this.documents.set(next);
    }
  }
  setSelectedFile(path?: string) {
    this.selectedFile.set(path);
  }
  updateScrollPosition(key: string, scroll: ScrollPosition) {
    const doc = this.documents.get()[key];

    if (doc) {
      this.documents.setKey(key, { ...doc, scroll });
    }
  }
  updateFile(key: string, value: string) {
    const doc = this.documents.get()[key];

    if (!doc || doc.value === value) {
      return;
    }

    if (this._locks.getFile(key)?.isLocked) {
      log.warn(`Refused an edit to a locked file: ${key}`);
      return;
    }

    this.documents.setKey(key, { ...doc, value });
  }
}
