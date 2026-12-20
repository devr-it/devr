import { useStore } from '@nanostores/react';
import {
  lazy,
  Suspense,
  useEffect,
  useState,
  type ChangeEvent,
  type ComponentProps,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type UIEvent,
} from 'react';
import { ClientOnly } from 'remix-utils/client-only';
import { ChatModeSwitch } from './ChatModeSwitch';
import { ComposerAttachments } from './ComposerAttachments';
import type { InspectedElementBar } from './ComposerNotices';
import { ComposerToolbar } from './ComposerToolbar';
import { ModelMenu } from './ModelMenu';
import { ModelSettingsPanel } from './ModelSettingsPanel';
import { SendButton } from './SendButton.client';
import type { ChatMode } from './chat-request';
import {
  composerPlaceholder,
  draftIsSendable,
  keyAction,
  sendButtonAction,
  type ComposerAction,
} from './composer-input';
import { takeFiles, type ImageAttachments } from './image-intake';
import { findProvider } from './model-choice';
import { useHubMentions } from '~/components/hub/HubPicker';
import { useTeamDefaults } from '~/lib/hooks/useTeamDefaults';
import { chatDocuments } from '~/lib/stores/conversation/chat-documents';
import { detectSoloLibrary, librarySolo } from '~/lib/stores/library';
import { terminalContextAttachments } from '~/lib/stores/terminal/terminalContext';
import type { DesignScheme } from '~/types/design-scheme';
import { classNames } from '~/utils/classNames';
import { PROVIDER_LIST } from '~/utils/constants';

// These dialogs are fetched the first time they open.
const ExpoQrModal = lazy(() => import('~/components/workbench/ExpoQrModal').then((m) => ({ default: m.ExpoQrModal })));
const McpTools = lazy(() => import('./MCPTools').then((m) => ({ default: m.McpTools })));

const ColorSchemeDialog = lazy(() =>
  import('~/components/ui/ColorSchemeDialog').then((m) => ({ default: m.ColorSchemeDialog })),
);

type PanelProps = ComponentProps<typeof ModelSettingsPanel>;
type Service = NonNullable<PanelProps['provider']>;
type PickedElement = ComponentProps<typeof InspectedElementBar>['element'] | null;

/** On/off state the composer is told about. */
type Flags = Record<
  'chatStarted' | 'isStreaming' | 'isListening' | 'qrModalOpen' | 'isModelSettingsCollapsed',
  boolean
>;

/** Model and provider, plus the collapsible settings panel under the composer. Without a provider list, every built-in one is offered. */
type ModelProps = Pick<
  PanelProps,
  'model' | 'setModel' | 'provider' | 'setProvider' | 'modelList' | 'apiKeys' | 'onApiKeysChange'
> & {
  providerList: Service[] | undefined;
  isModelLoading: PanelProps['isModelLoading'] | undefined;
  setIsModelSettingsCollapsed(collapsed: boolean): void;
};

/** The text being written, with its pictures, picked element and size limits. */
type DraftProps = ImageAttachments &
  Record<'TEXTAREA_MIN_HEIGHT' | 'TEXTAREA_MAX_HEIGHT', number> & {
    input: string;
    textareaRef: RefObject<HTMLTextAreaElement | null> | undefined;
    handleInputChange?(event: ChangeEvent<HTMLTextAreaElement>): void;
    handlePaste(event: React.ClipboardEvent): void;
    selectedElement?: PickedElement;
    setSelectedElement?(element: PickedElement): void;
  };

/** "Improve prompt" and its undo / dismiss notice. */
type HelperProps = Partial<{
  enhancingPrompt: boolean;
  promptEnhanced: boolean;
  enhancePrompt(): void;
  undoEnhancement(): void;
  dismissEnhancement(): void;
}>;

type ModeProps = Partial<{
  chatMode: ChatMode;
  setChatMode(mode: ChatMode): void;
  agentMode: boolean;
  setAgentMode(on: boolean): void;
  designScheme: DesignScheme;
  setDesignScheme(scheme: DesignScheme): void;
}>;

export type ChatBoxProps = Flags &
  ModelProps &
  DraftProps &
  HelperProps &
  ModeProps & {
    handleSendMessage(event: UIEvent, messageInput?: string): void;
    handleStop?(): void;
    handleFileUpload(): void;
    startListening(): void;
    stopListening(): void;
    exportChat?(): void;
    setQrModalOpen(open: boolean): void;
  };

const shellLook =
  'relative z-prompt mx-auto w-full rounded-[22px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-2 shadow-[var(--studio-shadow-md)] transition-[box-shadow,border-color] duration-200 focus-within:border-devr-elements-textTertiary focus-within:shadow-[var(--studio-shadow-lg)]';

const fieldLook =
  'w-full resize-none border-none bg-transparent pl-4 pr-16 pt-4 text-[15px] leading-relaxed text-devr-elements-textPrimary outline-none placeholder-devr-elements-textTertiary focus:outline-none focus-visible:shadow-none';

/** Marks the textarea while files are dragged over it, and takes them when dropped. */
function useFileDrop(take: (files: File[]) => void) {
  const [hovering, setHovering] = useState(false);

  // Each drag event is claimed; otherwise the browser would navigate to the dropped file.
  const claim = (next: boolean) => (drag: DragEvent) => {
    drag.preventDefault();
    setHovering(next);
  };

  const handlers = {
    onDragEnter: claim(true),
    onDragOver: claim(true),
    onDragLeave: claim(false),
    onDrop(drag: DragEvent) {
      claim(false)(drag);
      take(Array.from(drag.dataTransfer.files));
    },
  };

  return { hovering, handlers };
}

/** The settings panel's props, read off the composer's own. */
function panelFrom(box: ChatBoxProps): Omit<PanelProps, 'providerList'> {
  const { model, setModel, provider, setProvider, modelList, apiKeys, onApiKeysChange, isModelLoading } = box;

  return {
    hidden: box.isModelSettingsCollapsed,
    ...{ model, setModel, provider, setProvider, modelList, apiKeys, onApiKeysChange, isModelLoading },
  };
}

/** Renders a lazy dialog only after its first opening, then keeps it mounted for the closing animation. */
function OnceOpened({ opened, children }: { opened: boolean | undefined; children: ReactNode }) {
  if (opened === undefined) {
    return null;
  }

  return <Suspense fallback={null}>{children}</Suspense>;
}

/**
 * The composer. Attachments and notices sit on top, then the prompt with
 * its send / stop button, then a toolbar: the "+" menu, Improve, the Hub,
 * dictation and voice, tool access, Plan / Auto-accept and the model menu.
 */
export function ChatBox(props: ChatBoxProps) {
  const team = useTeamDefaults();

  // Where the platform runs AI (Devr Cloud), Devr picks the model: no model or service choices at all.
  const platformPicksModel = team?.platformKeysOnly === true;
  const inTeam = Boolean(team);
  const soloHub = useStore(librarySolo);

  // Hub skills and design systems come from the team workspace, or from this browser when working solo.
  const hubOn = inTeam || soloHub;

  useEffect(() => {
    if (!team) {
      void detectSoloLibrary();
    }
  }, [team]);

  const documents = useStore(chatDocuments);
  const terminalSnippets = useStore(terminalContextAttachments);

  // `undefined` until first opened, so the dialog's code is not downloaded up front.
  const [paletteOpen, setPaletteOpen] = useState<boolean>();
  const [toolsOpen, setToolsOpen] = useState<boolean>();

  const services = props.providerList ?? (PROVIDER_LIST as Service[]);
  const typed = props.handleInputChange;

  const pictures: ImageAttachments = {
    uploadedFiles: props.uploadedFiles,
    imageDataList: props.imageDataList,
    setUploadedFiles: props.setUploadedFiles,
    setImageDataList: props.setImageDataList,
  };

  const drop = useFileDrop((files) => void takeFiles(files, pictures));

  const mentions = useHubMentions({
    input: props.input,
    textareaRef: props.textareaRef,
    setInput: (value) => typed?.({ target: { value } } as ChangeEvent<HTMLTextAreaElement>),
  });

  const busy = Boolean(props.isStreaming || props.enhancingPrompt);

  const sendable = draftIsSendable({
    input: props.input,
    uploadCount: props.uploadedFiles.length,
    documentCount: documents.length,
    terminalContextCount: terminalSnippets.length,
  });

  const perform = (action: ComposerAction, event: UIEvent) => {
    const handlers: Partial<Record<ComposerAction, () => void>> = {
      send: () => props.handleSendMessage(event),
      stop: () => props.handleStop?.(),
    };
    handlers[action]?.();
  };

  const onKeyDown = (press: KeyboardEvent<HTMLTextAreaElement>) => {
    // While the Hub's @-menu is open it handles the keys first.
    if (hubOn && mentions.onKeyDown(press)) {
      return;
    }

    const action = keyAction({
      key: press.key,
      shiftKey: press.shiftKey,
      isComposing: press.nativeEvent.isComposing,
      busy,
    });

    // Keys the composer does not act on type as usual.
    if (action !== 'none') {
      press.preventDefault();
      perform(action, press);
    }
  };

  /** Choosing a model in the menu switches provider if needed and folds the settings panel. */
  const pickModel = (model: string, serviceName?: string) => {
    const service = findProvider<Service>(serviceName, props.providerList ?? [], PROVIDER_LIST as Service[]);

    if (service && service.name !== props.provider?.name) {
      props.setProvider?.(service);
    }

    props.setModel?.(model);
    props.setIsModelSettingsCollapsed(true);
  };

  const changeMode = (mode: ChatMode) => {
    props.setChatMode?.(mode);

    // Auto-accept always runs the agent loop; Plan never does.
    props.setAgentMode?.(mode === 'build');
  };

  const { designScheme, setDesignScheme, model, provider, modelList } = props;

  // A blue outline while files hover over the prompt.
  const { TEXTAREA_MIN_HEIGHT: minHeight, TEXTAREA_MAX_HEIGHT: maxHeight, textareaRef: fieldRef } = props;

  const fieldStyle = {
    minHeight,
    maxHeight,
    border: drop.hovering ? '2px solid #1488fc' : undefined,
  };

  return (
    <div className={classNames(shellLook, props.chatStarted ? 'max-w-chat' : 'max-w-[42rem]')}>
      <div>
        <ClientOnly>
          {() =>
            platformPicksModel ? null : (
              <ModelSettingsPanel
                {...panelFrom(props)}
                providerList={services}
                teamProviders={team?.providers}
                personalKeys={!team?.platformKeysOnly}
              />
            )
          }
        </ClientOnly>
      </div>
      <ComposerAttachments box={props} pictures={pictures} hubOn={hubOn} />

      <div className="relative rounded-[16px]">
        {hubOn && mentions.menu}
        <textarea
          ref={fieldRef}
          className={fieldLook}
          style={fieldStyle}
          placeholder={composerPlaceholder({ chatMode: props.chatMode, team: inTeam })}
          translate="no"
          value={props.input}
          disabled={!typed}
          onChange={(event) => typed?.(event)}
          onPaste={(event) => props.handlePaste(event)}
          onKeyDown={onKeyDown}
          {...drop.handlers}
        />
        <ClientOnly>
          {() => (
            <SendButton
              show={sendable || busy}
              isStreaming={busy}
              disabled={services.length === 0}
              onClick={(event) => perform(sendButtonAction({ busy, sendable }), event)}
            />
          )}
        </ClientOnly>

        <div className="flex items-center justify-between p-4 pt-2 text-sm">
          <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1.5">
            <ComposerToolbar
              box={props}
              hubOn={hubOn}
              team={inTeam}
              openPalette={() => setPaletteOpen(true)}
              openTools={() => setToolsOpen(true)}
            />
            <OnceOpened opened={paletteOpen}>
              <ColorSchemeDialog
                open={Boolean(paletteOpen)}
                onOpenChange={setPaletteOpen}
                {...{ designScheme, setDesignScheme }}
              />
            </OnceOpened>
            <OnceOpened opened={toolsOpen}>
              <McpTools open={Boolean(toolsOpen)} onOpenChange={setToolsOpen} />
            </OnceOpened>
            <ChatModeSwitch chatMode={props.chatMode} compact={props.chatStarted} onChange={changeMode} />
            {platformPicksModel ? null : (
              <ModelMenu
                {...{ model, provider, modelList }}
                onPick={pickModel}
                onMoreSettings={team ? undefined : () => props.setIsModelSettingsCollapsed(false)}
              />
            )}
          </div>
          <OnceOpened opened={props.qrModalOpen || undefined}>
            <ExpoQrModal open onClose={() => props.setQrModalOpen(false)} />
          </OnceOpened>
        </div>
      </div>
    </div>
  );
}
