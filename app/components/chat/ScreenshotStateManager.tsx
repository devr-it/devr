import { useEffect } from 'react';
import type { ImageAttachments } from './image-intake';

/*
 * The preview's screenshot tool lives in a different React tree from the
 * composer, so the composer leaves its picture state on `window` for it to
 * pick up (read back in workbench/screenshot-area.ts).
 */
const BRIDGE_KEYS = {
  setFiles: '__DEVR_SET_UPLOADED_FILES__',
  setImages: '__DEVR_SET_IMAGE_DATA_LIST__',
  files: '__DEVR_UPLOADED_FILES__',
  images: '__DEVR_IMAGE_DATA_LIST__',
} as const;

type Bridge = Record<(typeof BRIDGE_KEYS)[keyof typeof BRIDGE_KEYS], unknown>;

/** Renders nothing; keeps the window bridge in sync with the composer's attachments. */
export const ScreenshotStateManager = (attachments: ImageAttachments) => {
  const { uploadedFiles, imageDataList, setUploadedFiles, setImageDataList } = attachments;

  useEffect(() => {
    const host = window as unknown as Partial<Bridge>;

    if (setUploadedFiles && setImageDataList) {
      host[BRIDGE_KEYS.setFiles] = setUploadedFiles;
      host[BRIDGE_KEYS.setImages] = setImageDataList;
      host[BRIDGE_KEYS.files] = uploadedFiles;
      host[BRIDGE_KEYS.images] = imageDataList;
    }

    return () => {
      for (const key of Object.values(BRIDGE_KEYS)) {
        delete host[key];
      }
    };
  }, [uploadedFiles, imageDataList, setUploadedFiles, setImageDataList]);

  return null;
};
