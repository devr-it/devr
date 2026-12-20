import fc from 'fast-check';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  TEMPLATE_FILE_SIZE_LIMIT,
  decodeBase64,
  isGitMetadata,
  readAsText,
  starterFile,
  unpackTemplateArchive,
  withinTemplateSizeLimit,
} from './template-archive';

describe('withinTemplateSizeLimit', () => {
  it('keeps files below the limit and lockfiles of any size', () => {
    expect(withinTemplateSizeLimit('src/a.ts', TEMPLATE_FILE_SIZE_LIMIT - 1)).toBe(true);
    expect(withinTemplateSizeLimit('src/a.ts', TEMPLATE_FILE_SIZE_LIMIT)).toBe(false);

    for (const lockfile of ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'apps/web/pnpm-lock.yaml']) {
      expect(withinTemplateSizeLimit(lockfile, 10_000_000), lockfile).toBe(true);
    }

    expect(withinTemplateSizeLimit('not-a-package-lock.json.bak', 10_000_000)).toBe(false);
  });
});

describe('isGitMetadata', () => {
  it('matches only the .git entry and what is inside it', () => {
    expect(isGitMetadata('.git')).toBe(true);
    expect(isGitMetadata('.git/config')).toBe(true);

    for (const path of ['.gitignore', '.github/workflows/ci.yml', '.gitkeep', 'src/.git', 'a/.git/config']) {
      expect(isGitMetadata(path), path).toBe(false);
    }
  });
});

describe('readAsText', () => {
  it('round-trips any string without NUL characters', () => {
    fc.assert(
      fc.property(
        fc.string({ unit: 'grapheme' }).filter((text) => !text.includes('\0')),
        (text) => {
          expect(readAsText(new TextEncoder().encode(text))).toBe(text);
        },
      ),
    );
  });

  it('rejects bytes with a NUL or invalid UTF-8', () => {
    expect(readAsText(new Uint8Array([104, 0, 105]))).toBeNull();
    expect(readAsText(new Uint8Array([0xc3, 0x28]))).toBeNull();
  });
});

describe('decodeBase64', () => {
  it('ignores the line breaks GitHub puts in base64 content', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 200 }), (bytes) => {
        const encoded = btoa(String.fromCharCode(...bytes)).replace(/(.{20})/g, '$1\n');
        expect(Array.from(decodeBase64(encoded))).toEqual(Array.from(bytes));
      }),
    );
  });
});

describe('starterFile', () => {
  it('names a file after its last path segment', () => {
    expect(starterFile('a/b/c.ts', 'x')).toEqual({ name: 'c.ts', path: 'a/b/c.ts', content: 'x' });
    expect(starterFile('README.md', '')).toEqual({ name: 'README.md', path: 'README.md', content: '' });
  });
});

describe('unpackTemplateArchive', () => {
  it('strips the top folder and drops directories, binaries and oversized files', async () => {
    const zip = new JSZip();
    zip.file('repo-main/src/index.ts', 'export {}');
    zip.folder('repo-main/empty');
    zip.file('repo-main/icon.ico', new Uint8Array([0, 0, 1, 0]));
    zip.file('repo-main/data.json', '1'.repeat(TEMPLATE_FILE_SIZE_LIMIT));
    zip.file('elsewhere.txt', 'outside the top folder');

    const files = await unpackTemplateArchive(await zip.generateAsync({ type: 'arraybuffer' }));

    expect(files).toEqual([{ name: 'index.ts', path: 'src/index.ts', content: 'export {}' }]);
  });

  it('refuses an archive with no folder', async () => {
    const zip = new JSZip();
    zip.file('loose.txt', 'x');

    await expect(unpackTemplateArchive(await zip.generateAsync({ type: 'arraybuffer' }))).rejects.toThrow(
      'The template archive is empty',
    );
  });
});
