#!/usr/bin/env node
/*
 * Refreshes public/rg.wasm, the ripgrep build that code search runs in the
 * browser. The "ripgrep" package keeps it brotli-packed in lib/_rg.wasm.mjs;
 * run `pnpm run update:ripgrep-wasm` after upgrading that package.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { brotliDecompressSync } from 'node:zlib';

const packageLib = new URL('./', import.meta.resolve('ripgrep'));
const packed = await import(new URL('_rg.wasm.mjs', packageLib).href);
const wasm = brotliDecompressSync(packed.getCompressedBytes());

const publicDir = new URL('../public/', import.meta.url);

await mkdir(publicDir, { recursive: true });
await writeFile(new URL('rg.wasm', publicDir), wasm);

console.log(`public/rg.wasm: ${wasm.byteLength} bytes`);
