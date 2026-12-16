import JSZip from 'jszip';

/*
 * Makes brand material fit the studio's upload limit, in the browser: large
 * ZIPs are repacked with only what shapes a design system (styles, tokens,
 * guidelines, components, logos, a few brand images and guides), and photos,
 * videos, fonts' binary data and oversized documents are left out.
 */

export const UPLOAD_BUDGET = 24 * 1024 * 1024;

const TEXT = /\.(css|scss|sass|less|styl|js|cjs|mjs|jsx|ts|tsx|json|jsonc|md|mdx|txt|html?|svg|ya?ml|xml|tokens)$/i;
const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
const FONT = /\.(woff2?|ttf|otf)$/i;
const SKIP = /(^|\/)(node_modules|\.git|__MACOSX|\.next|dist|build|coverage)\/|(^|\/)\.DS_Store$/i;

const BRAND =
  /logo|brand|mark|wordmark|icon|palette|colou?r|token|theme|guideline|style|typograph|component|ui[-_ ]?kit/i;

const MINIFIED_JS = /(\.min\.js$|bundle|vendor|chunk)/i;

export interface SlimResult {
  files: File[];
  notes: string[];
}

/** Logos first, then brand material, then icons, then everything else. */
export function rank(path: string) {
  const name = path.toLowerCase();

  if (/logo|wordmark|logomark|brandmark/.test(name)) {
    return 0;
  }

  if (/brand|palette|colou?r|token|theme|guideline/.test(name)) {
    return 1;
  }

  return BRAND.test(name) ? 2 : 3;
}

export async function slimZip(file: File, budget: number): Promise<{ file: File; kept: number; skipped: number }> {
  const zip = await JSZip.loadAsync(file);
  const entries = Object.values(zip.files).filter((entry) => !entry.dir && !SKIP.test(entry.name));
  const out = new JSZip();

  const size = (entry: JSZip.JSZipObject) =>
    (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;

  let used = 0;
  let kept = 0;

  const add = async (entry: JSZip.JSZipObject, limit: number) => {
    const bytes = size(entry);

    if (bytes > limit || used + bytes > budget) {
      return false;
    }

    out.file(entry.name, await entry.async('uint8array'));
    used += bytes;
    kept++;

    return true;
  };

  // 1. Styles, tokens, guidelines and components: small and the most useful.
  for (const entry of entries.filter((item) => TEXT.test(item.name)).sort((a, b) => rank(a.name) - rank(b.name))) {
    await add(entry, MINIFIED_JS.test(entry.name) ? 0 : 400 * 1024);
  }

  // 2. Font names matter, their bytes do not: keep empty placeholders.
  for (const entry of entries.filter((item) => FONT.test(item.name))) {
    out.file(entry.name, new Uint8Array());
    kept++;
  }

  // 3. Brand images (logos, marks, icons first), then a few others.
  const images = entries
    .filter((item) => IMAGE.test(item.name))
    .sort((a, b) => rank(a.name) - rank(b.name) || size(a) - size(b));

  let imageCount = 0;

  for (const entry of images) {
    if (imageCount >= 10) {
      break;
    }

    if (await add(entry, 2 * 1024 * 1024)) {
      imageCount++;
    }
  }

  // 4. Guides and brand books, smallest and most brand-like first, while room is left.
  const pdfs = entries
    .filter((item) => /\.pdf$/i.test(item.name))
    .sort((a, b) => rank(a.name) - rank(b.name) || size(a) - size(b));

  for (const entry of pdfs.slice(0, 3)) {
    await add(entry, 12 * 1024 * 1024);
  }

  const blob = await out.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  const name = file.name.replace(/\.zip$/i, '') + '.zip';

  return { file: new File([blob], name, { type: 'application/zip' }), kept, skipped: entries.length - kept };
}

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Fits the files into the upload budget; large ZIPs are slimmed, other oversized files are left out. */
export async function slimFiles(files: File[], budget = UPLOAD_BUDGET): Promise<SlimResult> {
  const total = files.reduce((sum, file) => sum + file.size, 0);

  if (total <= budget) {
    return { files, notes: [] };
  }

  const notes: string[] = [];
  const result: File[] = [];
  const small = files.filter((file) => !/\.zip$/i.test(file.name));
  const zips = files.filter((file) => /\.zip$/i.test(file.name));

  let left = budget;

  for (const file of small.sort((a, b) => a.size - b.size)) {
    if (file.size <= left) {
      result.push(file);
      left -= file.size;
    } else {
      notes.push(`${file.name} (${mb(file.size)}) was left out: too large to upload with the rest`);
    }
  }

  for (const file of zips) {
    const share = Math.floor(left / zips.length);
    const slim = await slimZip(file, Math.max(share - 512 * 1024, 1024 * 1024));
    result.push(slim.file);
    left -= slim.file.size;
    notes.push(
      `Your ${mb(file.size)} ZIP was trimmed to ${mb(slim.file.size)} before upload: kept the ${slim.kept} design files (styles, tokens, guidelines, components, logos), left out ${slim.skipped} photos and large documents`,
    );
  }

  return { files: result, notes };
}
