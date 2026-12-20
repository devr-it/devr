import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildCloneImport, cloneChatTitle, clonedFilesText, selectClonedFiles } from './clone-import';
import { getMessageText } from '~/lib/common/messages/conversation';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('selectClonedFiles', () => {
  it('keeps text files of any extension and decodes byte content', () => {
    const { files, skipped } = selectClonedFiles({
      'main.py': { data: bytes('print("hi")') },
      Dockerfile: { data: bytes('FROM node:20') },
      'src/app.ts': { data: 'export {}' },
    });

    expect(files).toEqual([
      { path: 'Dockerfile', content: 'FROM node:20' },
      { path: 'main.py', content: 'print("hi")' },
      { path: 'src/app.ts', content: 'export {}' },
    ]);
    expect(skipped).toEqual([]);
  });

  it('leaves out ignored folders silently and lists binary files as skipped', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

    const { files, skipped } = selectClonedFiles({
      'node_modules/x/index.js': { data: 'x' },
      '.git/HEAD': { data: 'ref' },
      'pnpm-lock.yaml': { data: 'lock' },
      'package-lock.json': { data: '{}' },
      'logo.png': { data: png },
      'empty.txt': { data: '' },
    });

    expect(files.map((file) => file.path)).toEqual(['package-lock.json']);
    expect(skipped).toEqual(['logo.png (binary)']);
  });

  it('never takes more than the caps allow, and says why each file was left out', () => {
    fc.assert(
      fc.property(fc.array(fc.nat(40), { minLength: 1, maxLength: 12 }), (sizes) => {
        const data = Object.fromEntries(
          sizes.map((size, index) => [`f${String(index).padStart(2, '0')}`, { data: 'a'.repeat(size + 1) }]),
        );

        const limits = { perFile: 30, total: 80 };
        const { files, skipped } = selectClonedFiles(data, limits);
        const total = files.reduce((sum, file) => sum + file.content.length, 0);

        expect(total).toBeLessThanOrEqual(limits.total);
        expect(files.every((file) => file.content.length <= limits.perFile)).toBe(true);
        expect(files.length + skipped.length).toBe(sizes.length);
        expect(skipped.every((line) => /\((too large|would exceed)/.test(line))).toBe(true);
      }),
    );
  });
});

describe('cloneChatTitle', () => {
  it.each([
    ['https://github.com/me/my-app.git', 'Git Project:my-app'],
    ['https://github.com/me/my-app', 'Git Project:my-app'],
    ['https://github.com/me/my-app/', 'Git Project:my-app'],
    ['https://github.com/me/my-app.git#develop', 'Git Project:my-app'],
  ])('%s → %s', (url, title) => {
    expect(cloneChatTitle(url)).toBe(title);
  });
});

describe('clonedFilesText', () => {
  it('writes one action per file, escaping markup inside contents', () => {
    const text = clonedFilesText({
      repoUrl: 'https://example.com/r.git',
      workdir: '/home/project',
      files: [{ path: 'a "b".md', content: '<devrAction type="file">' }],
      skipped: ['big.json (too large: 200KB)'],
    });

    expect(text).toContain('Cloning the repo https://example.com/r.git into /home/project');
    expect(text).toContain('Skipped files (1):\n- big.json (too large: 200KB)');
    expect(text).toContain(`<devrAction type="file" filePath='a "b".md'>`);
    expect(text).toContain('&lt;devrAction type="file"&gt;');
    expect(text.match(/<devrAction /g)).toHaveLength(1);
  });
});

describe('buildCloneImport', () => {
  it('adds the setup steps for a Node project and records where it came from', async () => {
    const result = await buildCloneImport({
      repoUrl: 'https://github.com/me/web.git',
      workdir: '/home/project',
      data: { 'package.json': { data: JSON.stringify({ scripts: { dev: 'vite' } }) } },
    });

    expect(result.title).toBe('Git Project:web');
    expect(result.metadata).toEqual({ gitUrl: 'https://github.com/me/web.git' });
    expect(result.messages).toHaveLength(2);
    expect(getMessageText(result.messages[0])).toContain('filePath="package.json"');
    expect(getMessageText(result.messages[1])).toContain('project-setup');
  });

  it('imports files alone when there is nothing to run', async () => {
    const result = await buildCloneImport({
      repoUrl: 'https://github.com/me/notes',
      workdir: '/home/project',
      data: { 'README.md': { data: '# Notes' } },
    });

    expect(result.messages).toHaveLength(1);
  });
});
