import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { toast } from 'react-toastify';
import type { ElementInfo } from './Inspector';
import { flushVisualCheckpoint, recordVisualChange } from '~/lib/stores/workspace/visual-edits';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import { fallbackLoc, isSourceFile } from '~/lib/team/visual-edit';
import { EditHistory } from '~/lib/visual-editor/history';
import { askAiPrompt, publicFileName, textLabel, type VisualSelection } from '~/lib/visual-editor/panel-model';
import { planEdit, type EditRequest, type EditTarget } from '~/lib/visual-editor/source-edit';
import { WORK_DIR } from '~/utils/constants';
import { userMessage } from '~/utils/userMessage';

/*
 * The workbench side of the visual editor: turns edit mode on in the preview,
 * keeps the selected element, writes each change to its source file (a
 * normal file change, undoable here and restorable from its checkpoint) and
 * hands changes the code does not say plainly to the AI with their location.
 */

export interface VisualFallback {
  /** Why the change could not be made directly. */
  reason: string;
  where?: string;

  /** The change that was attempted, as a request for the AI. */
  request: string;
}

type FrameInfo = ElementInfo & {
  loc?: string | null;
  use?: string | null;
  textOnly?: boolean;
  isImage?: boolean;
  src?: string;
  count?: number;
  index?: number;
  hidden?: boolean;
};

function toSelection(info: FrameInfo): VisualSelection {
  return {
    tagName: info.tagName,
    loc: info.loc ?? null,
    use: info.use ?? null,
    classAttr: info.classAttr ?? info.className ?? '',
    text: info.textContent ?? '',
    textOnly: Boolean(info.textOnly),
    isImage: Boolean(info.isImage),
    src: info.src,
    count: info.count ?? 1,
    hidden: info.hidden,
    computed: info.styles,
    rect: info.rect,
  };
}

type StoreEntry = ReturnType<typeof workbenchStore.files.get>[string];

/** The entry's text, or undefined for folders, binaries and missing paths. */
const textOf = (entry: StoreEntry) => (entry?.type === 'file' && !entry.isBinary ? entry.content : undefined);

/** Every text file in the project, path to content. */
function textFiles(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(workbenchStore.files.get()).flatMap(([path, entry]) => {
      const text = textOf(entry);
      return text === undefined ? [] : [[path, text]];
    }),
  );
}

const readFile = (path: string) => textOf(workbenchStore.files.get()[path]);

export function sendToChat(prompt: string) {
  document.dispatchEvent(new CustomEvent('studio:send-prompt', { detail: prompt }));
}

export function useVisualEditor(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  setSelectedElement?: (element: ElementInfo | null) => void,
) {
  const [editMode, setEditMode] = useState(false);
  const [selection, setSelection] = useState<VisualSelection | null>(null);
  const [fallback, setFallback] = useState<VisualFallback | null>(null);
  const [busy, setBusy] = useState(false);
  const [, setHistoryVersion] = useState(0);
  const historyRef = useRef(new EditHistory());
  const frameInfoRef = useRef<FrameInfo | null>(null);
  const editModeRef = useRef(editMode);
  editModeRef.current = editMode;

  const post = useCallback(
    (message: Record<string, unknown>) => iframeRef.current?.contentWindow?.postMessage(message, '*'),
    [iframeRef],
  );

  const bumpHistory = () => setHistoryVersion((version) => version + 1);

  const select = useCallback(
    (info: FrameInfo | null) => {
      frameInfoRef.current = info;
      setSelection(info ? toSelection(info) : null);
      setSelectedElement?.(info);
    },
    [setSelectedElement],
  );

  /** Where the selected element is in the code: its stamp, or a match found in the files. */
  const target = useCallback((current: VisualSelection, files: Record<string, string>): EditTarget | string => {
    if (current.loc || current.use) {
      return { loc: current.loc, use: current.use, tagName: current.tagName };
    }

    const sources = Object.fromEntries(Object.entries(files).filter(([path]) => isSourceFile(path)));

    const found = fallbackLoc({
      files: sources,
      tagName: current.tagName,
      classAttr: current.classAttr,
      originalText: current.text,
      hasChildElements: !current.textOnly,
    });

    return 'loc' in found ? { loc: found.loc, tagName: current.tagName } : found.reason;
  }, []);

  /** Plans and writes one change. Returns false (and offers the AI) when it cannot be made directly. */
  const apply = useCallback(
    async (request: EditRequest, label: string, aiRequest: string): Promise<boolean> => {
      const current = selection;

      if (!current) {
        return false;
      }

      const files = textFiles();
      const where = target(current, files);

      if (typeof where === 'string') {
        setFallback({ reason: where, request: aiRequest });
        return false;
      }

      const plan = planEdit(files, where, request);

      if (!plan.ok) {
        setFallback({ reason: plan.reason, where: plan.where, request: aiRequest });
        return false;
      }

      setFallback(null);

      if (!plan.changed) {
        return true;
      }

      setBusy(true);

      try {
        await workbenchStore.saveFileContent(plan.path, plan.after);
        historyRef.current.push({ path: plan.path, before: plan.before, after: plan.after, label });
        recordVisualChange({ path: plan.path, before: plan.before, after: plan.after, label }, readFile);
        bumpHistory();

        return true;
      } catch (error) {
        toast.error(userMessage(error, 'Could not save the change.'));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [selection, target],
  );

  const replay = useCallback(async (direction: 'undo' | 'redo') => {
    const history = historyRef.current;
    const step = direction === 'undo' ? history.undo(readFile) : history.redo(readFile);
    bumpHistory();

    if (!step.ok) {
      if (!step.reason.startsWith('Nothing')) {
        toast.info(step.reason);
      }

      return;
    }

    const before = readFile(step.path) ?? '';

    try {
      await workbenchStore.saveFileContent(step.path, step.content);
      recordVisualChange(
        {
          path: step.path,
          before,
          after: step.content,
          label: `${direction === 'undo' ? 'Undid' : 'Redid'}: ${step.label}`,
        },
        readFile,
      );
    } catch (error) {
      toast.error(userMessage(error, 'Could not save the change.'));
    }
  }, []);

  const undo = useCallback(() => void replay('undo'), [replay]);
  const redo = useCallback(() => void replay('redo'), [replay]);

  const deselect = useCallback(() => {
    post({ type: 'DEVR_EDIT_DESELECT' });
    select(null);
    setFallback(null);
  }, [post, select]);

  const commitText = useCallback(
    async (previous: string, next: string) => {
      const ok = await apply(
        { kind: 'text', previous, next },
        textLabel(previous, next),
        `Change the text “${previous.trim()}” to “${next.trim()}”.`,
      );
      post({ type: 'DEVR_EDIT_TEXT_RESULT', ok });

      return ok;
    },
    [apply, post],
  );

  // Messages from the preview.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current?.contentWindow;

      if (!frame || event.source !== frame || !event.data || typeof event.data.type !== 'string') {
        return;
      }

      const data = event.data;

      switch (data.type) {
        case 'INSPECTOR_READY': {
          post({ type: 'INSPECTOR_ACTIVATE', active: editModeRef.current });

          // A full reload: pick the same element again.
          const info = frameInfoRef.current;

          if (editModeRef.current && info && (info.loc || info.use)) {
            post({ type: 'DEVR_EDIT_RESELECT', loc: info.loc, use: info.use, index: info.index ?? 0 });
          }

          break;
        }
        case 'INSPECTOR_CLICK':
          setFallback(null);
          select(data.elementInfo as FrameInfo);
          break;
        case 'DEVR_EDIT_UPDATE':
          select(data.elementInfo as FrameInfo);
          break;
        case 'DEVR_EDIT_LOST':
          select(null);
          break;
        case 'DEVR_EDIT_TEXT_COMMIT':
          if (typeof data.previous === 'string' && typeof data.next === 'string') {
            void commitText(data.previous, data.next);
          }

          break;
        case 'DEVR_EDIT_KEY':
          if (data.action === 'undo') {
            undo();
          } else if (data.action === 'redo') {
            redo();
          } else if (data.action === 'deselect') {
            select(null);
            setFallback(null);
          }

          break;
      }
    };

    window.addEventListener('message', onMessage);

    return () => window.removeEventListener('message', onMessage);
  }, [iframeRef, post, select, commitText, undo, redo]);

  // ⌘Z / ⇧⌘Z while the workbench (not a text field) has focus.
  useEffect(() => {
    if (!editMode) {
      return undefined;
    }

    const onKey = (event: KeyboardEvent) => {
      const element = event.target as HTMLElement | null;

      if (
        element &&
        (element.isContentEditable ||
          /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName) ||
          element.closest('.cm-editor'))
      ) {
        return;
      }

      const pressed = event.key.toLowerCase();
      const withModifier = event.metaKey || event.ctrlKey;

      // Mod+Z undoes (Shift adds redo), Mod+Y redoes, Escape drops the selection.
      const step = !withModifier
        ? null
        : pressed === 'y'
          ? 'redo'
          : pressed === 'z'
            ? event.shiftKey
              ? 'redo'
              : 'undo'
            : null;

      if (step) {
        event.preventDefault();
        void replay(step);
      } else if (pressed === 'escape' && selection) {
        deselect();
      }
    };

    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, [editMode, selection, replay, deselect]);

  const toggleEditMode = useCallback(() => {
    const next = !editModeRef.current;
    setEditMode(next);
    post({ type: 'INSPECTOR_ACTIVATE', active: next });

    if (!next) {
      select(null);
      setFallback(null);
      flushVisualCheckpoint();
    }
  }, [post, select]);

  // Leaving the preview (or the page) keeps pending edits as a checkpoint.
  useEffect(() => () => flushVisualCheckpoint(), []);

  const replaceImage = useCallback(
    async (image: File) => {
      if (!selection) {
        return;
      }

      if (!image.type.startsWith('image/') || image.size > 8 * 1024 * 1024) {
        toast.info('Choose an image up to 8 MB.');
        return;
      }

      const publicPath = (fileName: string) => `${WORK_DIR}/public/${fileName}`;
      const existing = workbenchStore.files.get();
      const name = publicFileName(image.name, (candidate) => Boolean(existing[publicPath(candidate)]));
      const path = publicPath(name);
      const previousFile = workbenchStore.selectedFile.get();

      setBusy(true);

      try {
        await workbenchStore.createFile(path, new Uint8Array(await image.arrayBuffer()));
        workbenchStore.setSelectedFile(previousFile);
      } catch (error) {
        toast.error(userMessage(error, 'Could not upload the image.'));
        return;
      } finally {
        setBusy(false);
      }

      await apply(
        { kind: 'attr', name: 'src', value: `/${name}` },
        `Image → ${name}`,
        `Use the image public/${name} (already uploaded) for this element.`,
      );
    },
    [selection, apply],
  );

  const askAi = useCallback(
    (request: string, note?: string) => {
      if (!selection || !request.trim()) {
        return;
      }

      flushVisualCheckpoint();
      sendToChat(askAiPrompt(selection, request, note));
      setFallback(null);
    },
    [selection],
  );

  return {
    editMode,
    toggleEditMode,
    selection,
    fallback,
    dismissFallback: () => setFallback(null),
    busy,
    apply,
    commitText,
    startTextEdit: () => post({ type: 'DEVR_EDIT_START_TEXT' }),
    selectParent: () => post({ type: 'DEVR_EDIT_PARENT' }),
    deselect,
    undo,
    redo,
    canUndo: historyRef.current.canUndo,
    canRedo: historyRef.current.canRedo,
    replaceImage,
    askAi,
  };
}
