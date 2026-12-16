import { PHOTO_SIZE, squareCrop, validatePickedPhoto } from '~/lib/team/account';

/*
 * Shrinks a picked picture to a PHOTO_SIZE square in the browser, so only a
 * small image is uploaded and stored. WebP where the browser can encode it,
 * otherwise JPEG.
 */

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();

    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };

    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('That image could not be opened. Try a JPEG or PNG.'));
    };
    image.src = url;
  });
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

export async function resizePhoto(file: File): Promise<Blob> {
  const problem = validatePickedPhoto(file);

  if (problem) {
    throw new Error(problem);
  }

  const image = await loadImage(file);
  const crop = squareCrop(image.naturalWidth, image.naturalHeight);

  if (crop.size === 0) {
    throw new Error('That image is empty.');
  }

  const canvas = document.createElement('canvas');
  canvas.width = PHOTO_SIZE;
  canvas.height = PHOTO_SIZE;

  const context = canvas.getContext('2d');

  if (!context) {
    throw new Error('Your browser could not prepare the photo.');
  }

  context.imageSmoothingQuality = 'high';
  context.drawImage(image, crop.x, crop.y, crop.size, crop.size, 0, 0, PHOTO_SIZE, PHOTO_SIZE);

  const webp = await toBlob(canvas, 'image/webp', 0.86);

  if (webp && webp.type === 'image/webp') {
    return webp;
  }

  const jpeg = await toBlob(canvas, 'image/jpeg', 0.88);

  if (!jpeg) {
    throw new Error('Your browser could not prepare the photo.');
  }

  return jpeg;
}

/** Reads a blob as a data URL (for the local, signed-out profile). */
export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Unreadable'));
    reader.onerror = () => reject(reader.error ?? new Error('Unreadable'));
    reader.readAsDataURL(blob);
  });
}
