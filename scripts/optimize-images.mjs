#!/usr/bin/env node

/*
 * `pnpm optimize:images`: for every PNG or JPEG under public/, writes a WebP
 * copy next to it (same name, .webp) and a recompressed copy (<name>.optimized).
 * Originals are left alone, so the results can be compared before swapping.
 */

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const ROOT = 'public';
const RASTER = new Set(['.png', '.jpg', '.jpeg']);
const QUALITY = 85;

async function* imagesUnder(folder) {
  for (const item of await readdir(folder, { withFileTypes: true })) {
    const itemPath = path.join(folder, item.name);

    if (item.isDirectory()) {
      yield* imagesUnder(itemPath);
    } else if (item.isFile() && RASTER.has(path.extname(item.name).toLowerCase())) {
      yield itemPath;
    }
  }
}

async function shrink(imagePath) {
  const extension = path.extname(imagePath);
  const webpPath = imagePath.slice(0, -extension.length) + '.webp';
  const source = sharp(imagePath);
  const { width, height } = await source.metadata();

  console.log(`${imagePath}: ${width}x${height}`);

  await source.clone().webp({ quality: QUALITY, effort: 6 }).toFile(webpPath);

  // The last format call decides the encoder, so the recompressed copy is PNG.
  await source
    .clone()
    .jpeg({ quality: QUALITY, progressive: true, mozjpeg: true })
    .png({ quality: QUALITY, compressionLevel: 9 })
    .toFile(`${imagePath}.optimized`);

  console.log(`  wrote ${webpPath}`);
}

console.log(`Optimising images under ${ROOT}/`);

for await (const imagePath of imagesUnder(ROOT)) {
  try {
    await shrink(imagePath);
  } catch (error) {
    console.error(`  skipped ${imagePath}: ${error instanceof Error ? error.message : error}`);
  }
}

console.log('Done.');
