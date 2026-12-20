import { ClientOnly } from 'remix-utils/client-only';
import { AttachmentMenu } from './AttachmentMenu';
import type { ChatBoxProps } from './ChatBox';
import { ImproveButton } from './ComposerNotices';
import { SpeechRecognitionButton, VoiceModeButton } from './SpeechRecognition';
import { ToolAccessMenu } from './ToolAccessMenu';
import { useComposerConnectors } from './useComposerConnectors';
import { HubPicker } from '~/components/hub/HubPicker';
import { useMCPStore } from '~/lib/stores/integrations/mcp';

type Slice = Pick<
  ChatBoxProps,
  | 'input'
  | 'isStreaming'
  | 'isListening'
  | 'enhancingPrompt'
  | 'enhancePrompt'
  | 'handleFileUpload'
  | 'startListening'
  | 'stopListening'
>;

interface ComposerToolbarProps {
  box: Slice;
  hubOn: boolean;

  /** In a team workspace, tool access is set by the workspace, so its menu is hidden. */
  team: boolean;
  openPalette(): void;
  openTools(): void;
}

/** The left part of the row under the prompt: "+" menu, Improve, Hub, dictation, voice and tool access. */
export function ComposerToolbar({ box, hubOn, team, openPalette, openTools }: ComposerToolbarProps) {
  const mcp = {
    ready: useMCPStore((store) => store.isInitialized),
    searching: useMCPStore((store) => store.settings.webSearchEnabled),
    setSearching: useMCPStore((store) => store.setWebSearchEnabled),
  };

  const connectors = useComposerConnectors();
  const improving = box.enhancingPrompt;
  const hasText = box.input.trim().length > 0;

  return (
    <>
      <ClientOnly>
        {() => (
          <AttachmentMenu
            connectors={connectors.connectors}
            onConnectorEnabledChange={connectors.setConnectorEnabled}
            webSearchEnabled={mcp.searching}
            onWebSearchEnabledChange={mcp.setSearching}
            mcpToolsInitialized={mcp.ready}
            onOpenMcpTools={openTools}
            onOpenDesignDialog={openPalette}
            onAttachFile={() => box.handleFileUpload()}
            onEnhancePrompt={() => box.enhancePrompt?.()}
            enhancingPrompt={improving}
            isEnhanceDisabled={!box.input || improving}
          />
        )}
      </ClientOnly>
      {improving || hasText ? (
        <ImproveButton improving={improving} disabled={box.isStreaming} onClick={box.enhancePrompt} />
      ) : null}
      {hubOn ? <ClientOnly>{() => <HubPicker />}</ClientOnly> : null}
      <SpeechRecognitionButton
        isListening={box.isListening}
        disabled={box.isStreaming}
        onStart={box.startListening}
        onStop={box.stopListening}
      />
      <ClientOnly>{() => <VoiceModeButton onStart={box.stopListening} />}</ClientOnly>
      {team ? null : <ClientOnly>{() => <ToolAccessMenu />}</ClientOnly>}
    </>
  );
}
