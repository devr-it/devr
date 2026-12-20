/*
 * Pure pieces of the preview screenshot tool: the dragged rectangle, where it
 * sits in a captured screen frame, and handing the image to the chat input.
 */

export interface Point {
  x: number;
  y: number;
}

export interface Area {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Drags shorter than this on either side are treated as a stray click. */
export const MIN_SELECTION_PX = 4;

/** The rectangle between two corners, whichever way the drag went. */
export function areaBetween(a: Point, b: Point): Area {
  return {
    left: Math.min(a.x, b.x),
    top: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

export function isUsableArea(area: Area): boolean {
  return area.width >= MIN_SELECTION_PX && area.height >= MIN_SELECTION_PX;
}

/*
 * The shared frame includes browser chrome the page cannot measure, so the
 * page-to-frame mapping is nudged by a fixed amount that was tuned by hand:
 * 9px left, and 26px down (40px of toolbar less 14px).
 */
const FRAME_NUDGE = { x: -9, y: 40 - 14 };

export interface FrameGeometry {
  /** Where the selection overlay's container sits in the viewport. */
  container: { left: number; top: number };
  scroll: Point;
  viewport: { width: number; height: number };
  frame: { width: number; height: number };
}

/** The part of the captured frame, in frame pixels, that shows `area` (overlay pixels). */
export function frameSourceArea(area: Area, geometry: FrameGeometry): Area {
  const scaleX = geometry.frame.width / geometry.viewport.width;
  const scaleY = geometry.frame.height / geometry.viewport.height;
  const pageX = geometry.container.left + area.left + geometry.scroll.x + FRAME_NUDGE.x;
  const pageY = geometry.container.top + area.top + geometry.scroll.y + FRAME_NUDGE.y;

  return {
    left: Math.round(pageX * scaleX),
    top: Math.round(pageY * scaleY),
    width: Math.round(area.width * scaleX),
    height: Math.round(area.height * scaleY),
  };
}

/*
 * The chat input publishes its attachment state on window (see
 * ScreenshotStateManager), since the preview and the chat are separate trees.
 */
interface ChatAttachmentBridge {
  __DEVR_SET_UPLOADED_FILES__?: (files: File[]) => void;
  __DEVR_SET_IMAGE_DATA_LIST__?: (images: string[]) => void;
  __DEVR_UPLOADED_FILES__?: File[];
  __DEVR_IMAGE_DATA_LIST__?: string[];
}

/** Adds the image to the chat's attachments. False when no chat input is listening. */
export function attachToChat(file: File, dataUrl: string, host: object = window): boolean {
  const bridge = host as ChatAttachmentBridge;
  const setFiles = bridge.__DEVR_SET_UPLOADED_FILES__;
  const setImages = bridge.__DEVR_SET_IMAGE_DATA_LIST__;

  if (!setFiles || !setImages) {
    return false;
  }

  setFiles([...(bridge.__DEVR_UPLOADED_FILES__ ?? []), file]);
  setImages([...(bridge.__DEVR_IMAGE_DATA_LIST__ ?? []), dataUrl]);

  return true;
}
