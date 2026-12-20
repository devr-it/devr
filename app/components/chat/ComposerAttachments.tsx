import { ClientOnly } from 'remix-utils/client-only';
import { AttachedPictures } from './AttachedPictures';
import type { ChatBoxProps } from './ChatBox';
import { ImprovedPromptNotice, InspectedElementBar } from './ComposerNotices';
import { DocumentChips } from './DocumentChips';
import { ScreenshotStateManager } from './ScreenshotStateManager';
import { TerminalContextAttachments } from './TerminalContextAttachments';
import type { ImageAttachments } from './image-intake';
import { SummonChips } from '~/components/hub/HubPicker';

type Slice = Pick<
  ChatBoxProps,
  | 'selectedElement'
  | 'setSelectedElement'
  | 'promptEnhanced'
  | 'enhancingPrompt'
  | 'undoEnhancement'
  | 'dismissEnhancement'
>;

interface ComposerAttachmentsProps {
  box: Slice;
  pictures: ImageAttachments;

  /** Hub skills and design systems are available, so summoned ones show as chips. */
  hubOn: boolean;
}

/** Drops the entry at `index` from both picture lists, which stay index-aligned. */
function removePicture(pictures: ImageAttachments, index: number) {
  const keep = (_: unknown, at: number) => at !== index;
  pictures.setUploadedFiles?.(pictures.uploadedFiles.filter(keep));
  pictures.setImageDataList?.(pictures.imageDataList.filter(keep));
}

/** What rides along with the next message, plus the notices above the prompt. */
export function ComposerAttachments({ box, pictures, hubOn }: ComposerAttachmentsProps) {
  const picked = box.selectedElement;
  const showImproved = Boolean(box.promptEnhanced) && !box.enhancingPrompt;

  return (
    <>
      <AttachedPictures
        files={pictures.uploadedFiles}
        previews={pictures.imageDataList}
        onRemove={(index) => removePicture(pictures, index)}
      />
      <DocumentChips />
      <TerminalContextAttachments />
      <ClientOnly>{() => <ScreenshotStateManager {...pictures} />}</ClientOnly>
      {picked ? <InspectedElementBar element={picked} onClear={() => box.setSelectedElement?.(null)} /> : null}
      {showImproved ? <ImprovedPromptNotice onUndo={box.undoEnhancement} onDismiss={box.dismissEnhancement} /> : null}
      {hubOn ? <SummonChips /> : null}
    </>
  );
}
