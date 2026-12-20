import { describe, expect, it } from 'vitest';
import {
  initialsFor,
  normalizeDisplayName,
  PHOTO_INPUT_MAX_BYTES,
  PHOTO_MAX_BYTES,
  photoUrlFor,
  sniffPhotoType,
  squareCrop,
  validateDisplayName,
  validatePhoto,
  validatePickedPhoto,
} from './account';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

const WEBP = new Uint8Array(
  [...'RIFF']
    .map((c) => c.charCodeAt(0))
    .concat(
      [0, 0, 0, 0],
      [...'WEBP'].map((c) => c.charCodeAt(0)),
    ),
);

const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

describe('photo validation', () => {
  it('recognises JPEG, PNG and WebP by their bytes', () => {
    expect(sniffPhotoType(JPEG)).toBe('image/jpeg');
    expect(sniffPhotoType(PNG)).toBe('image/png');
    expect(sniffPhotoType(WEBP)).toBe('image/webp');
    expect(sniffPhotoType(SVG)).toBeNull();
    expect(sniffPhotoType(new Uint8Array())).toBeNull();
  });

  it('accepts a small image whose bytes match its type', () => {
    expect(validatePhoto({ type: 'image/webp', size: WEBP.length, bytes: WEBP })).toBeNull();
    expect(validatePhoto({ type: 'image/jpeg', size: JPEG.length, bytes: JPEG })).toBeNull();
  });

  it('rejects other types, including SVG', () => {
    expect(validatePhoto({ type: 'image/svg+xml', size: SVG.length, bytes: SVG })).toMatch(/JPEG, PNG or WebP/);
    expect(validatePhoto({ type: 'text/html', size: 10 })).toMatch(/JPEG, PNG or WebP/);
  });

  it('rejects a file whose bytes do not match its declared type', () => {
    expect(validatePhoto({ type: 'image/png', size: SVG.length, bytes: SVG })).toMatch(/not a valid image/);
    expect(validatePhoto({ type: 'image/png', size: JPEG.length, bytes: JPEG })).toMatch(/not a valid image/);
  });

  it('rejects empty and oversized photos', () => {
    expect(validatePhoto({ type: 'image/png', size: 0 })).toMatch(/empty/);
    expect(validatePhoto({ type: 'image/png', size: PHOTO_MAX_BYTES + 1 })).toMatch(/too large/);
    expect(validatePhoto({ type: 'image/png', size: PHOTO_MAX_BYTES })).toBeNull();
  });

  it('checks a picked file before it is shrunk', () => {
    expect(validatePickedPhoto({ type: 'image/heic', size: 3_000_000 })).toBeNull();
    expect(validatePickedPhoto({ type: 'application/pdf', size: 1000 })).toMatch(/image file/);
    expect(validatePickedPhoto({ type: 'image/jpeg', size: PHOTO_INPUT_MAX_BYTES + 1 })).toMatch(/20 MB/);
  });

  it('cuts the centred square from any picture', () => {
    expect(squareCrop(400, 300)).toEqual({ x: 50, y: 0, size: 300 });
    expect(squareCrop(300, 500)).toEqual({ x: 0, y: 100, size: 300 });
    expect(squareCrop(256, 256)).toEqual({ x: 0, y: 0, size: 256 });
  });

  it('builds a cache-busting photo address only when there is a photo', () => {
    expect(photoUrlFor(null)).toBeNull();
    expect(photoUrlFor('2026-12-14 10:00:00+00')).toBe('/api/account/photo?v=2026-12-14%2010%3A00%3A00%2B00');
  });
});

describe('display name', () => {
  it('collapses spaces and trims', () => {
    expect(normalizeDisplayName('  Ada   Lovelace ')).toBe('Ada Lovelace');
    expect(normalizeDisplayName(42)).toBe('');
  });

  it('requires a name of reasonable length', () => {
    expect(validateDisplayName('   ')).toMatch(/Enter your name/);
    expect(validateDisplayName('x'.repeat(81))).toMatch(/under 80/);
    expect(validateDisplayName('Ada')).toBeNull();
  });

  it('shows up to two initials', () => {
    expect(initialsFor('Ada Lovelace King')).toBe('AL');
    expect(initialsFor('ada')).toBe('A');
    expect(initialsFor('')).toBe('?');
  });
});
