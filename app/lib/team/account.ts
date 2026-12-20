/*
 * Rules for a team member's own account details (name and photo), shared by
 * the Settings page and the /api/account routes so both reject the same input.
 */

/** Photo types the server stores; the browser converts any picked image to one of these. */
export const PHOTO_TYPES = ['image/webp', 'image/jpeg', 'image/png'] as const;
export type PhotoType = (typeof PHOTO_TYPES)[number];

/** The stored photo is a ~256 px square; this is far above what that needs. */
export const PHOTO_MAX_BYTES = 512 * 1024;

/** Largest original the browser will try to shrink (a phone photo is usually under this). */
export const PHOTO_INPUT_MAX_BYTES = 20 * 1024 * 1024;

/** Width and height of the stored photo in pixels. */
export const PHOTO_SIZE = 256;

export const NAME_MAX_LENGTH = 80;

export function isPhotoType(value: unknown): value is PhotoType {
  return typeof value === 'string' && (PHOTO_TYPES as readonly string[]).includes(value);
}

/** Reads the file signature, so a renamed file cannot pass as an image. */
export function sniffPhotoType(bytes: Uint8Array): PhotoType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

  if (bytes.length >= png.length && png.every((value, index) => bytes[index] === value)) {
    return 'image/png';
  }

  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));

  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
    return 'image/webp';
  }

  return null;
}

/** Checks a photo before it is stored. Returns a message for the person, or null when it is fine. */
export function validatePhoto(photo: { type: string; size: number; bytes?: Uint8Array }): string | null {
  if (!isPhotoType(photo.type)) {
    return 'Use a JPEG, PNG or WebP image.';
  }

  if (photo.size <= 0) {
    return 'That image is empty.';
  }

  if (photo.size > PHOTO_MAX_BYTES) {
    return 'That image is too large. Try a smaller one.';
  }

  if (photo.bytes && sniffPhotoType(photo.bytes) !== photo.type) {
    return 'That file is not a valid image.';
  }

  return null;
}

/** Checks a file the person picked, before the browser shrinks it. */
export function validatePickedPhoto(file: { type: string; size: number }): string | null {
  if (!file.type.startsWith('image/')) {
    return 'Choose an image file, such as a JPEG or PNG.';
  }

  if (file.size > PHOTO_INPUT_MAX_BYTES) {
    return 'That image is larger than 20 MB. Choose a smaller one.';
  }

  return null;
}

/** The centred square to cut from a picture so it fills a circle without stretching. */
export function squareCrop(width: number, height: number): { x: number; y: number; size: number } {
  const size = Math.max(0, Math.min(width, height));

  return { x: Math.round((width - size) / 2), y: Math.round((height - size) / 2), size };
}

export function normalizeDisplayName(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

export function validateDisplayName(value: unknown): string | null {
  const name = normalizeDisplayName(value);

  if (!name) {
    return 'Enter your name.';
  }

  if (name.length > NAME_MAX_LENGTH) {
    return `Keep your name under ${NAME_MAX_LENGTH} characters.`;
  }

  return null;
}

/** One or two letters for the circle shown when there is no photo. */
export function initialsFor(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || '?'
  );
}

/** Address of the signed-in member's photo; the version makes a new photo bypass the cache. */
export function photoUrlFor(version: string | null | undefined): string | null {
  return version ? `/api/account/photo?v=${encodeURIComponent(version)}` : null;
}
