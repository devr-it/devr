import { useStore } from '@nanostores/react';
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { ExpoQrModal } from './ExpoQrModal';
import { PortDropdown } from './PortDropdown';
import { pageIsDark, PreviewDeviceFrame } from './PreviewDeviceFrame';
import { PreviewWaiting } from './PreviewWaiting';
import { PreviewWindowMenu } from './PreviewWindowMenu';
import { ScreenshotSelector } from './ScreenshotSelector';
import { VisualEditPanel } from './VisualEditPanel';
import {
  PREVIEW_ALLOW,
  PREVIEW_SANDBOX,
  choosePreview,
  frameColor,
  joinPreviewUrl,
  normalizePath,
  standaloneWindowUrl,
} from './preview-model';
import { ResizeHandle, usePreviewResize } from './preview-resize';
import { openAtSize, WINDOW_SIZES, type WindowSize } from './preview-window';
import { usePreviewMessages } from './usePreviewMessages';
import { useVisualEditor } from './useVisualEditor';
import { IconButton } from '~/components/ui/IconButton';
import { useCanEdit, useCanRun } from '~/lib/hooks/useCanEdit';
import { appTest, runAppTest } from '~/lib/stores/app-test';
import { streamingState } from '~/lib/stores/conversation/streaming';
import { expoUrlAtom } from '~/lib/stores/preview/qrCodeStore';
import { previewReloads } from '~/lib/stores/sandbox';
import { workbenchStore } from '~/lib/stores/workspace/workbench';

/** Reports the element picked in visual edit mode (or null when the pick is dropped). */
type PickReporter = NonNullable<Parameters<typeof useVisualEditor>[1]>;

type PreviewProps = {
  /** Accepted for callers that track the picked element; the preview itself only reports picks. */
  readonly selectedElement?: Parameters<PickReporter>[0];
  readonly setSelectedElement?: PickReporter;
};

/** A toolbar button for an on/off setting: `glyph` and `label` may differ per state. */
function SettingToggle(props: {
  on: boolean;
  flip: () => void;
  glyph: string | [whenOn: string, whenOff: string];
  label: string | [whenOn: string, whenOff: string];
  highlight?: boolean;
}): ReactNode {
  const pick = (value: string | [string, string]) => (typeof value === 'string' ? value : value[props.on ? 0 : 1]);

  return (
    <IconButton
      icon={pick(props.glyph)}
      title={pick(props.label)}
      onClick={props.flip}
      className={props.highlight && props.on ? 'bg-devr-elements-background-depth-3' : ''}
    />
  );
}

/** For someone who may not start the project: its app shows only while an editor has it running. */
function ViewerWaiting() {
  return (
    <div role="status" className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center">
      <span className="i-ph:app-window text-3xl text-devr-elements-textTertiary" aria-hidden="true" />
      <div className="text-sm font-medium text-devr-elements-textPrimary">The app isn’t running right now</div>
      <div className="max-w-xs text-xs text-devr-elements-textSecondary">
        It runs while someone who can edit has the project open. Reload this page then to see it.
      </div>
    </div>
  );
}

/** Toolbar cluster layout, shared by the left and right button groups. */
const TOOL_GROUP = 'flex items-center gap-2';

const WINDOW_CHROME = 'menubar=no,toolbar=no,location=no,status=no';

/** The running app, with an address bar, device sizes, the app tester and direct visual editing. */
export const Preview = memo(({ setSelectedElement }: PreviewProps) => {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);

  const { previews: previewsAtom, files: filesAtom } = workbenchStore;
  const previews = useStore(previewsAtom);
  const files = useStore(filesAtom);
  const building = useStore(streamingState);
  const mobileUrl = useStore(expoUrlAtom);
  const test = useStore(appTest);

  // Viewers use the app; sending areas to the chat, testing for fixes and direct edits are for editors.
  const canEdit = useCanEdit();
  const canRun = useCanRun();

  // Which server is shown: the person's pick while it runs, otherwise the lowest port.
  const [pickedPort, setPickedPort] = useState<number | null>(null);
  const [portMenuOpen, setPortMenuOpen] = useState(false);
  const active = choosePreview(previews, pickedPort);
  const activeIndex = active ? previews.indexOf(active) : 0;
  const baseUrl = active?.baseUrl;

  // The address bar and the page the frame loads; both start over when the server changes.
  const [typedPath, setTypedPath] = useState('/');
  const [frameUrl, setFrameUrl] = useState<string | undefined>(undefined);

  useEffect(() => {
    setFrameUrl(baseUrl);
    setTypedPath('/');
  }, [baseUrl]);

  // Shown over the frame until the page in it has loaded (a first compile can take a while).
  const [loadedUrl, setLoadedUrl] = useState<string | undefined>(undefined);

  const [paused, setPaused] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);

  // Device mode: a resizable screen, or the chosen device drawn around the app.
  const [deviceMode, setDeviceMode] = useState(false);
  const [landscape, setLandscape] = useState(false);
  const [frameInPreview, setFrameInPreview] = useState(false);
  const [frameInWindow, setFrameInWindow] = useState(true);
  const [deviceSize, setDeviceSize] = useState<WindowSize>(WINDOW_SIZES[0]);
  const resize = usePreviewResize(rootRef, deviceMode);
  const drawnDevice = deviceMode && frameInPreview;
  const bareScreen = deviceMode && !frameInPreview;

  const visual = useVisualEditor(frameRef, setSelectedElement);
  usePreviewMessages(frameRef, building);

  useEffect(() => {
    const sync = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', sync);

    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);

  const reload = () => {
    const frame = frameRef.current;

    if (frame) {
      // Assigning the same address reloads the page the frame is on.
      frame.src = frame.src;
    }
  };

  // The page in the frame has to load again: its link had run out, or its server came back.
  useEffect(() => previewReloads.listen(reload), []);

  const flipFullscreen = () => {
    const root = rootRef.current;

    const request =
      !fullscreen && root ? root.requestFullscreen() : document.fullscreenElement && document.exitFullscreen();

    // The browser may refuse (no user gesture, or not allowed here); nothing to undo.
    void Promise.resolve(request).catch(() => undefined);
  };

  const goTo = () => {
    if (!baseUrl) {
      return;
    }

    const path = normalizePath(typedPath);
    setTypedPath(path);
    setFrameUrl(joinPreviewUrl(baseUrl, path));
    addressRef.current?.blur();
  };

  const openTab = () => {
    const url = frameUrl ?? baseUrl;

    if (url) {
      window.open(url, '_blank');
    }
  };

  const openWindow = () => {
    if (!baseUrl) {
      return;
    }

    const { url, name } = standaloneWindowUrl(baseUrl);
    window.open(url, name, `width=1280,height=720,${WINDOW_CHROME},resizable=yes`);
  };

  const pickSize = (size: WindowSize) => {
    setDeviceSize(size);
    openAtSize({
      baseUrl,
      pageUrl: frameUrl,
      size,
      landscape,
      framed: frameInWindow,
      frameColor: () => frameColor(pageIsDark()),
    });
  };

  const hasFiles = Object.values(files).some((entry) => entry?.type === 'file');
  const testing = test.status === 'running';

  const frame = (screen?: { width: number; height: number }) => (
    <iframe
      ref={frameRef}
      title="preview"
      src={frameUrl}
      onLoad={() => setLoadedUrl(frameUrl)}
      sandbox={PREVIEW_SANDBOX}
      allow={PREVIEW_ALLOW}
      className={
        screen ? 'block border-none bg-white' : 'h-full w-full border-none bg-devr-elements-background-depth-1'
      }
      style={screen ? { width: screen.width, height: screen.height } : undefined}
    />
  );

  return (
    <div ref={rootRef} className="relative flex h-full w-full flex-col">
      {portMenuOpen ? (
        <div className="z-iframe-overlay absolute h-full w-full" onClick={() => setPortMenuOpen(false)} />
      ) : null}

      <div className="flex items-center gap-2 bg-devr-elements-background-depth-2 p-2">
        <div className={TOOL_GROUP}>
          <IconButton icon="i-ph:arrow-clockwise" onClick={reload} title="Reload" />
          <SettingToggle
            on={paused}
            flip={() => setPaused(!paused)}
            glyph={['i-ph:play', 'i-ph:pause']}
            label={['Resume Preview', 'Pause Preview']}
          />
          {canEdit ? (
            <SettingToggle
              highlight
              on={selecting}
              flip={() => setSelecting(!selecting)}
              glyph="i-ph:selection"
              label="Select an area to send to the chat"
            />
          ) : null}
        </div>

        <div className="flex flex-grow items-center gap-1 rounded-full border border-devr-elements-borderColor bg-devr-elements-preview-addressBar-background px-1 py-1 text-sm text-devr-elements-preview-addressBar-text hover:bg-devr-elements-preview-addressBar-backgroundHover focus-within:bg-devr-elements-preview-addressBar-backgroundActive focus-within:text-devr-elements-preview-addressBar-textActive focus-within-border-devr-elements-borderColorActive hover:focus-within:bg-devr-elements-preview-addressBar-backgroundActive">
          <PortDropdown
            previews={previews}
            activePreviewIndex={activeIndex}
            setActivePreviewIndex={(index) => setPickedPort(previews[index]?.port ?? null)}
            isDropdownOpen={portMenuOpen}
            setIsDropdownOpen={setPortMenuOpen}
            setHasSelectedPreview={() => undefined}
          />
          <input
            ref={addressRef}
            type="text"
            title="URL Path"
            aria-label="Page address"
            className="w-full outline-none bg-transparent"
            value={typedPath}
            disabled={!active}
            onChange={({ target }) => setTypedPath(target.value)}
            onKeyDown={({ key }) => key === 'Enter' && goTo()}
          />
        </div>

        <div className={TOOL_GROUP}>
          {canEdit ? (
            <IconButton
              icon={testing ? 'i-svg-spinners:90-ring-with-bg' : 'i-ph:check-square-offset'}
              onClick={runAppTest}
              disabled={!active || testing}
              title="Test the app: click through pages, buttons and forms"
            />
          ) : null}
          <SettingToggle
            on={deviceMode}
            flip={() => setDeviceMode(!deviceMode)}
            glyph="i-ph:devices"
            label={['Switch to Responsive Mode', 'Switch to Device Mode']}
          />
          {mobileUrl ? <IconButton icon="i-ph:qr-code" onClick={() => setQrOpen(true)} title="Show QR" /> : null}
          <ExpoQrModal open={qrOpen} onClose={() => setQrOpen(false)} />
          {deviceMode ? (
            <>
              <SettingToggle
                on={landscape}
                flip={() => setLandscape(!landscape)}
                glyph="i-ph:device-rotate"
                label={['Switch to Portrait', 'Switch to Landscape']}
              />
              <SettingToggle
                on={frameInPreview}
                flip={() => setFrameInPreview(!frameInPreview)}
                glyph={['i-ph:device-mobile', 'i-ph:device-mobile-slash']}
                label={['Hide Device Frame', 'Show Device Frame']}
              />
            </>
          ) : null}
          {canEdit ? (
            <button
              type="button"
              onClick={visual.toggleEditMode}
              disabled={!active}
              aria-pressed={visual.editMode}
              title={visual.editMode ? 'Stop editing (changes are saved)' : 'Edit the app directly: click any element'}
              className={`flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors disabled:opacity-40 ${
                visual.editMode
                  ? 'bg-accent-500 text-onaccent'
                  : 'bg-transparent text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textPrimary'
              }`}
            >
              <span className="i-ph:cursor-click text-sm" />
              {visual.editMode ? 'Done' : 'Edit'}
            </button>
          ) : null}
          <SettingToggle
            on={fullscreen}
            flip={flipFullscreen}
            glyph={['i-ph:arrows-in', 'i-ph:arrows-out']}
            label={['Exit Full Screen', 'Full Screen']}
          />
          <PreviewWindowMenu
            selectedSize={deviceSize}
            landscape={landscape}
            withFrame={frameInWindow}
            onToggleLandscape={() => setLandscape((value) => !value)}
            onToggleFrame={() => setFrameInWindow((value) => !value)}
            onOpenTab={openTab}
            onOpenWindow={openWindow}
            onPickSize={pickSize}
          />
        </div>
      </div>

      <div
        className={`flex flex-1 items-center justify-center overflow-auto border-t border-devr-elements-borderColor ${
          bareScreen ? 'bg-devr-elements-background-depth-2 px-6 py-4' : ''
        }`}
      >
        {/* The screen. The resize handles find it by its data-preview-screen attribute and drag its width. */}
        <div
          data-preview-screen=""
          className="relative flex items-center justify-center"
          style={{
            width: bareScreen ? `${resize.widthPercent}%` : '100%',
            height: '100%',
            overflow: bareScreen ? 'visible' : 'auto',
            background: 'var(--devr-elements-bg-depth-1)',
            boxShadow: bareScreen
              ? '0 0 0 1px var(--devr-elements-borderColor), 0 8px 24px rgba(0,0,0,0.08)'
              : undefined,
          }}
        >
          {!active && !canRun ? (
            <ViewerWaiting />
          ) : !active ? (
            <PreviewWaiting building={building} hasFiles={hasFiles} />
          ) : paused ? (
            <p className="m-0 flex w-full h-full items-center justify-center text-sm text-devr-elements-textSecondary">
              Preview paused. Press play in the toolbar to resume.
            </p>
          ) : (
            <>
              {drawnDevice ? (
                <PreviewDeviceFrame size={deviceSize} landscape={landscape}>
                  {(screen) => frame(screen)}
                </PreviewDeviceFrame>
              ) : (
                frame()
              )}
              {frameUrl && loadedUrl !== frameUrl ? (
                <div
                  role="status"
                  className="pointer-events-none absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3 py-1 text-xs text-devr-elements-textSecondary"
                >
                  <span className="i-svg-spinners:90-ring-with-bg text-sm" aria-hidden="true" />
                  Opening your app…
                </div>
              ) : null}
              <ScreenshotSelector
                isSelectionMode={selecting}
                setIsSelectionMode={setSelecting}
                containerRef={frameRef}
              />
            </>
          )}

          {bareScreen ? (
            <>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute left-1/2 top-[-25px] -translate-x-1/2 rounded px-2 py-0.5 text-xs transition-opacity duration-300"
                style={{
                  background: 'var(--devr-elements-bg-depth-3, rgba(0,0,0,0.7))',
                  color: 'var(--devr-elements-textPrimary, #fff)',
                  opacity: resize.isResizing ? 1 : 0,
                }}
              >
                {resize.currentWidth}px
              </div>
              <ResizeHandle side="left" startResizing={resize.startResizing} />
              <ResizeHandle side="right" startResizing={resize.startResizing} />
            </>
          ) : null}
        </div>
      </div>

      <VisualEditPanel
        selection={visual.editMode ? visual.selection : null}
        fallback={visual.fallback}
        busy={visual.busy}
        canUndo={visual.canUndo}
        canRedo={visual.canRedo}
        onApply={visual.apply}
        onCommitText={visual.commitText}
        onStartTextEdit={visual.startTextEdit}
        onSelectParent={visual.selectParent}
        onClose={visual.deselect}
        onUndo={visual.undo}
        onRedo={visual.redo}
        onReplaceImage={(file) => void visual.replaceImage(file)}
        onAskAi={visual.askAi}
        onDismissFallback={visual.dismissFallback}
      />
    </div>
  );
});
