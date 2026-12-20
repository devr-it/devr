/*
 * The app panel to the right of the chat. A header (chat focus toggle, view tabs,
 * Logs, the ⋯ menu, close) sits over a vertical split: the views on top, the
 * terminal drawer below. Code, Changes and Preview are sliding panes that stay
 * mounted once visited; Data and Settings cover them as overlays.
 *
 * The panel renders nothing until the chat has started, then slides its width in
 * and out with `workbenchStore.showWorkbench`.
 */
import { useStore } from '@nanostores/react';
import { motion } from 'framer-motion';
import { lazy, memo, Suspense, useEffect, useState, type ReactNode } from 'react';
import * as Split from 'react-resizable-panels';
import { toast as notify } from 'react-toastify';
import { ChangedFilesPopover } from './ChangedFilesPopover';
import { EditorPanel } from './EditorPanel';
import type { ElementInfo as PickedElement } from './Inspector';
import { SplitHandle as ChatSplitter } from './SplitHandle';
import { WorkbenchMenu, type ExportChat } from './WorkbenchMenu';
import { DataPanel, SettingsPanel } from './WorkspacePanels';
import { DEFAULT_TERMINAL_SIZE as DRAWER_SHARE, TerminalTabs as TerminalDrawer } from './terminal/TerminalTabs';
import { useWorkbenchView } from './useWorkbenchView';
import { foldVisualChange, isOverlayView, paneOffset, VIEW_TABS, type SlidingPane } from './workbench-model';
import { TOGGLE_TERMINAL_EVENT } from '~/components/team/studio-events';
import { Slider as ViewTabs } from '~/components/ui/Slider';
import Hint from '~/components/ui/Tooltip';
import useMediaBelow from '~/lib/hooks';
import { useCanRun } from '~/lib/hooks/useCanEdit';
import { chatStore as chatLayout } from '~/lib/stores/conversation/chat';
import { usePreviewStore as previewRegistry } from '~/lib/stores/preview/previews';
import { visualFileChange } from '~/lib/stores/workspace/visual-edits';
import { workbenchStore as bench, type WorkbenchViewType as ViewId } from '~/lib/stores/workspace/workbench';
import type { FileHistory as ChangeTrail } from '~/types/actions';
import { classNames as cx } from '~/utils/classNames';
import { PANEL_EASE } from '~/utils/motion';

// Diff and Preview are large; their code is fetched the first time they are shown.
const DiffView = lazy(async () => ({ default: (await import('./DiffView')).DiffView }));
const Preview = lazy(async () => ({ default: (await import('./Preview')).Preview }));

/** Every prop is optional; without `chatStarted` the panel renders nothing. */
type WorkbenchProps = Partial<{
  chatStarted: boolean;

  /** The model is writing: the editor is read-only meanwhile. */
  isStreaming: boolean;
  metadata: { gitUrl?: string };

  /** The element picked with the preview inspector, shared with the chat input. */
  selectedElement: PickedElement | null;
  setSelectedElement(element: PickedElement | null): void;
  exportChat: ExportChat;
}>;

/** Narrower than this, the panel takes the full width and the chat cannot sit beside it. */
const NARROW_BELOW_PX = 1024;

const SLIDE = { duration: 0.2, ease: PANEL_EASE };

const WIDTH_STATES = {
  hidden: { width: 0, transition: SLIDE },
  shown: { width: 'var(--workbench-width)', transition: SLIDE },
};

const ROUND_ICON_BUTTON =
  'flex h-8 w-8 items-center justify-center rounded-[9px] bg-transparent text-devr-elements-textSecondary ' +
  'hover:bg-devr-elements-background-depth-2 hover:text-devr-elements-textPrimary';

function PaneSpinner() {
  return (
    <div className="flex h-full items-center justify-center">
      <span className="i-ph:spinner block animate-spin text-2xl text-devr-elements-textTertiary" />
    </div>
  );
}

/** Code, Changes or Preview: on screen when selected, parked left or right of it otherwise. */
function SlidingView(props: { pane: SlidingPane; showing: ViewId; children: ReactNode }) {
  const parkedAt = props.pane === 'code' ? '0%' : '100%';

  return (
    <motion.div
      data-pane={props.pane}
      className="absolute inset-0"
      initial={{ x: parkedAt }}
      animate={{ x: paneOffset(props.pane, props.showing) }}
      transition={{ ease: PANEL_EASE }}
    >
      {props.children}
    </motion.div>
  );
}

/** Per-file change history for the Changes view, fed by visual edits made in the preview. */
function useChangeTrail() {
  const [trail, setTrail] = useState<Record<string, ChangeTrail>>({});

  useEffect(() => {
    return visualFileChange.listen((change) => {
      if (change) {
        setTrail((before) => foldVisualChange(before, change));
      }
    });
  }, []);

  return { trail, setTrail };
}

/** Marks <html data-workspace> while the panel is open, so the side rail can fold up. */
function useWorkspaceFlag(on: boolean) {
  useEffect(() => {
    const { dataset } = document.documentElement;

    const clear = () => {
      delete dataset.workspace;
    };

    if (on) {
      dataset.workspace = '';
    } else {
      clear();
    }

    return clear;
  }, [on]);
}

async function saveOpenFile() {
  try {
    await bench.saveCurrentDocument();
  } catch {
    notify.error('Failed to update file content');
    return;
  }

  // other tabs previewing this project reload to pick up the saved file
  previewRegistry().refreshAllPreviews();
}

/**
 * Keeps the editor's documents in step with the project files. It runs even while
 * the panel renders nothing, so saves and model writes always find their document.
 */
function useDocumentMirror() {
  const files = useStore(bench.files);

  useEffect(() => {
    bench.setDocuments(files);
  }, [files]);
}

/** The Code view, wired to the editor state in the workbench store. */
function CodeView(props: { readOnly?: boolean; trail: Record<string, ChangeTrail> }) {
  const files = useStore(bench.files);
  const openDoc = useStore(bench.currentDocument);
  const picked = useStore(bench.selectedFile);
  const dirty = useStore(bench.unsavedFiles);

  return (
    <EditorPanel
      files={files}
      fileHistory={props.trail}
      editorDocument={openDoc}
      selectedFile={picked}
      unsavedFiles={dirty}
      isStreaming={props.readOnly}
      onFileSelect={(path) => bench.setSelectedFile(path)}
      onFileSave={() => void saveOpenFile()}
      onFileReset={() => bench.resetCurrentDocument()}
      onEditorChange={(update) => bench.setCurrentDocumentContent(update.content)}
      onEditorScroll={(position) => bench.setCurrentDocumentScrollPosition(position)}
    />
  );
}

export const Workbench = memo((props: WorkbenchProps) => {
  const { chatStarted = false } = props;
  const shown = useStore(bench.showWorkbench);
  const logsOpen = useStore(bench.showTerminal);
  const chatVisible = useStore(chatLayout).showChat;
  const narrow = useMediaBelow(NARROW_BELOW_PX);
  const view = useWorkbenchView();

  // The terminal runs commands in the project's sandbox, which people who only view it may not.
  const canRun = useCanRun();
  const { trail, setTrail } = useChangeTrail();

  useDocumentMirror();
  useWorkspaceFlag(chatStarted && shown);

  // with the panel closed, a hidden chat would leave the screen empty: bring it back
  useEffect(() => {
    if (!shown && !chatVisible) {
      chatLayout.setKey('showChat', true);
    }
  }, [shown, chatVisible]);

  // the command palette and keyboard shortcut toggle the logs drawer from anywhere
  useEffect(() => {
    if (!canRun) {
      return undefined;
    }

    const flip = () => bench.toggleTerminal();
    window.addEventListener(TOGGLE_TERMINAL_EVENT, flip);

    return () => window.removeEventListener(TOGGLE_TERMINAL_EVENT, flip);
  }, [canRun]);

  if (!chatStarted) {
    return null;
  }

  const showing = view.selected;
  const chatFocusLabel = chatVisible ? 'Focus on the app' : 'Show chat';

  const reviewChange = (path: string) => {
    bench.setSelectedFile(path);
    bench.currentView.set('diff');
  };

  const placement = cx(
    'fixed bottom-6 top-[calc(var(--header-height)+1.2rem)] z-0 w-[var(--workbench-inner-width)]',
    'transition-[left,width] duration-200 devr-ease-cubic-bezier',
    shown ? 'left-[var(--workbench-left)]' : 'left-[100%]',
    narrow && 'w-full',
    narrow && shown && 'left-0',
  );

  const logsLook = logsOpen
    ? 'bg-devr-elements-background-depth-3 text-devr-elements-textPrimary'
    : 'bg-transparent text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-2 hover:text-devr-elements-textPrimary';

  return (
    <motion.div
      className="z-workbench shrink-0"
      variants={WIDTH_STATES}
      initial="hidden"
      animate={shown ? 'shown' : 'hidden'}
    >
      <div className={placement}>
        {shown && chatVisible && !narrow && <ChatSplitter />}
        <div className="absolute inset-0 px-2 lg:px-4">
          <div className="sy-wb flex h-full flex-col overflow-hidden rounded-[18px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[var(--studio-shadow-md)]">
            <header className="flex items-center gap-1.5 border-b border-devr-elements-borderColor px-2.5 py-2">
              <Hint tooltip={chatVisible ? 'Focus on the app (hide chat)' : 'Show chat'}>
                <button
                  type="button"
                  aria-label={chatFocusLabel}
                  disabled={narrow || !(shown || !chatVisible)}
                  className={cx(ROUND_ICON_BUTTON, 'disabled:opacity-40')}
                  onClick={() => chatLayout.setKey('showChat', !chatVisible)}
                >
                  <span
                    className={cx(chatVisible ? 'i-ph:arrows-out-simple' : 'i-ph:arrows-in-simple', 'text-[17px]')}
                  />
                </button>
              </Hint>
              <div className="sy-wb-tabs min-w-0 overflow-x-auto">
                <ViewTabs options={VIEW_TABS} selected={showing} setSelected={view.select} />
              </div>
              {showing === 'diff' && <ChangedFilesPopover fileHistory={trail} onSelectFile={reviewChange} />}
              <span className="ml-auto" />
              {canRun ? (
                <button
                  type="button"
                  aria-pressed={logsOpen}
                  className={cx(
                    'inline-flex h-8 items-center gap-1.5 rounded-[9px] px-2.5 text-[12.5px] transition-colors',
                    logsLook,
                  )}
                  onClick={() => bench.toggleTerminal()}
                >
                  <span className="i-ph:terminal-window text-[15px]" />
                  <span className="sy-wb-label">Logs</span>
                </button>
              ) : null}
              <WorkbenchMenu exportChat={props.exportChat} />
              <Hint tooltip="Close panel">
                <button
                  type="button"
                  aria-label="Close panel"
                  className={ROUND_ICON_BUTTON}
                  onClick={() => bench.showWorkbench.set(false)}
                >
                  <span className="i-ph:x text-[16px]" />
                </button>
              </Hint>
            </header>

            <Split.Group orientation="vertical" className="min-h-0 flex-1">
              <Split.Panel minSize={20} defaultSize={logsOpen && canRun ? 100 - DRAWER_SHARE : '100%'}>
                <div className="relative h-full overflow-hidden">
                  <SlidingView pane="code" showing={showing}>
                    <CodeView readOnly={props.isStreaming} trail={trail} />
                  </SlidingView>

                  {view.visited.has('diff') && (
                    <SlidingView pane="diff" showing={showing}>
                      <Suspense fallback={<PaneSpinner />}>
                        <DiffView fileHistory={trail} setFileHistory={setTrail} />
                      </Suspense>
                    </SlidingView>
                  )}

                  {isOverlayView(showing) && (
                    <div className="absolute inset-0 z-10">
                      {showing === 'data' ? <DataPanel /> : <SettingsPanel />}
                    </div>
                  )}

                  {view.visited.has('preview') && (
                    <SlidingView pane="preview" showing={showing}>
                      <Suspense fallback={<PaneSpinner />}>
                        <Preview
                          selectedElement={props.selectedElement}
                          setSelectedElement={props.setSelectedElement}
                        />
                      </Suspense>
                    </SlidingView>
                  )}
                </div>
              </Split.Panel>
              {canRun ? (
                <>
                  <Split.Separator />
                  <TerminalDrawer />
                </>
              ) : null}
            </Split.Group>
          </div>
        </div>
      </div>
    </motion.div>
  );
});
