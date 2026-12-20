import { toast } from 'react-toastify';
import { partitionImages } from './composer-input';
import { attachDocumentFiles } from '~/lib/stores/conversation/chat-documents';

/*
 * Where composer files land, whichever way they arrived (picker, paste, drop).
 * Documents turn into document chips, images into attachments with a data-URL
 * preview, and everything else is declined with a toast.
 */

/** The composer's image attachment state: parallel lists of files and their previews. */
export interface ImageAttachments {
  uploadedFiles: File[];
  imageDataList: string[];
  setUploadedFiles?: (next: File[]) => void;
  setImageDataList?: (next: string[]) => void;
}

export function readAsDataUrl(blob: Blob): Promise<string> {
  const reader = new FileReader();

  const done = new Promise<string>((onDone, onFail) => {
    reader.addEventListener('load', () => onDone(String(reader.result)));
    reader.addEventListener('error', () => onFail(reader.error ?? new Error('Could not read the file')));
  });
  reader.readAsDataURL(blob);

  return done;
}

/** Reads every image, then appends all that worked in a single update so none are lost. */
export async function addImages(images: File[], target: ImageAttachments): Promise<void> {
  if (!images.length) {
    return;
  }

  const outcomes = await Promise.allSettled(images.map((image) => readAsDataUrl(image)));
  const keptFiles: File[] = [];
  const keptPreviews: string[] = [];

  outcomes.forEach((outcome, at) => {
    const image = images[at];

    if (outcome.status === 'rejected') {
      toast.error(`${image.name || 'The image'} could not be read.`);
      return;
    }

    keptFiles.push(image);
    keptPreviews.push(outcome.value);
  });

  if (!keptFiles.length) {
    return;
  }

  target.setUploadedFiles?.(target.uploadedFiles.concat(keptFiles));
  target.setImageDataList?.(target.imageDataList.concat(keptPreviews));
}

/** Documents become chips; images become attachments; other files get a toast. */
export async function takeFiles(files: File[], target: ImageAttachments): Promise<void> {
  const leftovers = await attachDocumentFiles(files);
  const sorted = partitionImages(leftovers);

  if (sorted.rejected.length) {
    const names = sorted.rejected.map((file) => file.name).join(', ');
    toast.info(`${names} can't be attached. Use an image or a document (PDF, Word, Markdown, text).`);
  }

  await addImages(sorted.images, target);
}
