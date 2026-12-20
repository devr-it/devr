import { describe, expect, it } from 'vitest';
import {
  batchesForWrite,
  cleanRelativePath,
  filesForImport,
  finderName,
  forgetFolder,
  getDesktop,
  importSummary,
  isLostFolderError,
  projectFilesForDisk,
  rememberedFolder,
  rememberFolder,
  saveSummary,
} from './folders';
import type { FileMap } from '~/lib/common/file-tree';

const bridge = {
  isDesktop: true,
  apiVersion: 1,
  platform: 'darwin',
  pickFolder: async () => null,
  readFolder: async () => ({ name: '', files: [], skipped: [], truncated: false }),
  writeFiles: async () => ({ written: [] }),
  revealInFinder: async () => undefined,
};

describe('desktop bridge detection', () => {
  it('finds the bridge only in the desktop app', () => {
    expect(getDesktop({ devrDesktop: bridge })).toBe(bridge);
    expect(getDesktop({})).toBeNull();
    expect(getDesktop(undefined)).toBeNull();
    expect(getDesktop({ devrDesktop: { ...bridge, apiVersion: 2 } })).toBeNull();
    expect(getDesktop({ devrDesktop: { isDesktop: true, apiVersion: 1 } })).toBeNull();
  });

  it('names the file manager for each platform', () => {
    expect(finderName('darwin')).toBe('Finder');
    expect(finderName('win32')).toBe('File Explorer');
    expect(finderName('linux')).toBe('your file manager');
  });
});

describe('paths', () => {
  it('keeps safe relative paths and refuses the rest', () => {
    expect(cleanRelativePath('src/App.tsx')).toBe('src/App.tsx');
    expect(cleanRelativePath('./src/App.tsx')).toBe('src/App.tsx');
    expect(cleanRelativePath('/src/App.tsx')).toBe('src/App.tsx');
    expect(cleanRelativePath('../secret')).toBeNull();
    expect(cleanRelativePath('a/../b')).toBeNull();
    expect(cleanRelativePath('node_modules/x/index.js')).toBeNull();
    expect(cleanRelativePath('pkg/.git/config')).toBeNull();
    expect(cleanRelativePath('C:\\Windows\\x')).toBeNull();
    expect(cleanRelativePath('what?.txt')).toBeNull();
    expect(cleanRelativePath('~/x')).toBeNull();
    expect(cleanRelativePath('a//b')).toBeNull();
    expect(cleanRelativePath('')).toBeNull();
  });
});

describe('opening a folder', () => {
  it('imports text files, leaves out build output, and counts what the desktop app skipped', () => {
    const result = filesForImport({
      name: 'shop',
      files: [
        { path: 'src/main.ts', content: 'main', size: 4 },
        { path: 'package.json', content: '{}', size: 2 },
        { path: 'dist/bundle.js', content: 'x', size: 1 },
        { path: 'debug.log', content: 'x', size: 1 },
      ],
      skipped: [
        { path: 'logo.png', reason: 'binary' },
        { path: 'video.txt', reason: 'too-large' },
      ],
      truncated: false,
    });

    expect(result.files.map((file) => file.path)).toEqual(['package.json', 'src/main.ts']);
    expect(result.ignored).toBe(2);
    expect(result.skipped).toBe(2);
    expect(result.binary).toEqual(['logo.png']);
    expect(importSummary('shop', result)).toBe('Opened “shop” (2 files); left out 2 pictures and large files.');
  });

  it('says when the folder was too big to read completely', () => {
    const result = filesForImport({
      name: 'big',
      files: [{ path: 'a.txt', content: 'a', size: 1 }],
      skipped: [],
      truncated: true,
    });

    expect(importSummary('big', result)).toBe('Opened “big” (1 file); the folder was too big to read completely.');
  });
});

describe('saving a project', () => {
  const files: FileMap = {
    '/home/project': { type: 'folder' },
    '/home/project/src': { type: 'folder' },
    '/home/project/src/App.tsx': { type: 'file', content: 'app', isBinary: false },
    '/home/project/index.html': { type: 'file', content: '<html>', isBinary: false },
    '/home/project/logo.png': { type: 'file', content: '', isBinary: true },
    '/home/project/node_modules/react/index.js': { type: 'file', content: 'x', isBinary: false },
    '/elsewhere/file.txt': { type: 'file', content: 'x', isBinary: false },
    '/home/project/gone.txt': undefined,
  } as unknown as FileMap;

  it('maps project files to paths inside the folder', () => {
    const project = projectFilesForDisk(files, '/home/project');

    expect(project.files).toEqual([
      { path: 'index.html', content: '<html>' },
      { path: 'src/App.tsx', content: 'app' },
    ]);
    expect(project.skippedBinary).toBe(1);
    expect(project.skippedOther).toBe(2);
    expect(project.bytes).toBe(9);
    expect(saveSummary('shop', 2, project)).toBe(
      'Saved 2 files to “shop”. 3 files stayed in Devr only (pictures and other non-text files).',
    );
    expect(saveSummary('shop', 1, { skippedBinary: 0, skippedOther: 0 })).toBe('Saved 1 file to “shop”.');
  });

  it('splits large saves into calls the desktop app accepts', () => {
    const many = Array.from({ length: 5 }, (_, index) => ({ path: `f${index}`, content: 'abcd' }));

    expect(batchesForWrite(many, { files: 2, bytes: 1000 }).map((batch) => batch.length)).toEqual([2, 2, 1]);
    expect(batchesForWrite(many, { files: 100, bytes: 9 }).map((batch) => batch.length)).toEqual([2, 2, 1]);
    expect(batchesForWrite([{ path: 'huge', content: 'x'.repeat(50) }], { files: 10, bytes: 10 })).toHaveLength(1);
    expect(batchesForWrite([])).toEqual([]);
  });
});

describe('remembering folders', () => {
  it('finds a folder under any of the project ids and forgets it by folder id', () => {
    const folder = { id: 'f1', name: 'shop' };

    rememberFolder(['record-1', undefined, 'url-1'], folder);
    expect(rememberedFolder(['url-1'])).toEqual(folder);
    expect(rememberedFolder([undefined, 'record-1'])).toEqual(folder);
    expect(rememberedFolder(['other'])).toBeNull();

    forgetFolder('f1');
    expect(rememberedFolder(['record-1', 'url-1'])).toBeNull();
  });

  it('recognises errors that mean the folder must be picked again', () => {
    expect(isLostFolderError(new Error('This folder id has expired.'))).toBe(true);
    expect(isLostFolderError(new Error('That folder is no longer available. Choose it again.'))).toBe(true);
    expect(isLostFolderError(new Error('Unknown folder'))).toBe(true);
    expect(isLostFolderError(new Error('Path leaves the folder'))).toBe(false);
  });
});
