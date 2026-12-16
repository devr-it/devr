// Generates app icons from assets/logo.svg into build-resources/:
//   icon.png  1024px, macOS grid (artwork inset with transparent margin), also used for Linux
//   icon.icns macOS, icon.ico Windows (full bleed, 16-256px)
// Run after changing the logo: npm run icons
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import png2icons from 'png2icons';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'build-resources');
const svg = await readFile(path.join(root, 'assets', 'logo.svg'));

await mkdir(out, { recursive: true });

const render = (size) => sharp(svg, { density: Math.ceil((72 * size) / 64) }).resize(size, size).png().toBuffer();

// macOS Big Sur+ icon grid: 824px artwork centered on a 1024px canvas, with a soft shadow.
const artwork = await render(824);
const shadow = await sharp({
  create: { width: 1024, height: 1024, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
})
  .composite([
    {
      input: Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect x="100" y="112" width="824" height="824" rx="193" fill="black" fill-opacity="0.28"/></svg>`,
      ),
    },
  ])
  .blur(14)
  .png()
  .toBuffer();
const macIcon = await sharp(shadow)
  .composite([{ input: artwork, left: 100, top: 100 }])
  .png()
  .toBuffer();

await writeFile(path.join(out, 'icon.png'), macIcon);

const icns = png2icons.createICNS(macIcon, png2icons.BICUBIC2, 0);
if (!icns) throw new Error('Could not create icon.icns');
await writeFile(path.join(out, 'icon.icns'), icns);

const fullBleed = await render(1024);
const ico = png2icons.createICO(fullBleed, png2icons.BICUBIC2, 0, false, true);
if (!ico) throw new Error('Could not create icon.ico');
await writeFile(path.join(out, 'icon.ico'), ico);

console.log('Icons written to build-resources/');
