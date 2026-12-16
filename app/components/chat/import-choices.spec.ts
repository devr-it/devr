import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  pathInFolder,
  pickFolderFiles,
  skippedBinaryMessage,
  tooManyFilesMessage,
  zipChatTitle,
  zipFollowUpPrompt,
} from './import-choices';

const picked = (webkitRelativePath: string) => ({ webkitRelativePath });

describe('zipFollowUpPrompt', () => {
  it('asks for a review of Expo apps even when they have a package.json', () => {
    expect(zipFollowUpPrompt({ hasExpoConfig: true, hasPackageJson: true })).toContain('Review the code structure');
    expect(zipFollowUpPrompt({ hasExpoConfig: true, hasPackageJson: true })).toContain('Do not run any install');
  });

  it('asks to start other Node projects and says nothing otherwise', () => {
    expect(zipFollowUpPrompt({ hasExpoConfig: false, hasPackageJson: true })).toContain('start the development server');
    expect(zipFollowUpPrompt({ hasExpoConfig: false, hasPackageJson: false })).toBeUndefined();
  });
});

describe('zipChatTitle', () => {
  it('drops the extension in any case and nothing else', () => {
    expect(zipChatTitle('my-app.zip')).toBe('my-app');
    expect(zipChatTitle('my-app.ZIP')).toBe('my-app');
    expect(zipChatTitle('my.zip.app')).toBe('my.zip.app');
  });
});

describe('skippedBinaryMessage', () => {
  it('uses the singular for one file', () => {
    expect(skippedBinaryMessage(1)).toBe('Skipping 1 binary file');
    expect(skippedBinaryMessage(4)).toBe('Skipping 4 binary files');
  });
});

describe('pickFolderFiles', () => {
  it('drops generated folders relative to the chosen folder, whatever the folder is called', () => {
    fc.assert(
      fc.property(fc.constantFrom('dist', 'build', 'node_modules', 'app'), (root) => {
        const result = pickFolderFiles([picked(`${root}/node_modules/x.js`), picked(`${root}/src/main.ts`)]);

        expect(result).toEqual({ kind: 'ok', folderName: root, files: [picked(`${root}/src/main.ts`)] });
      }),
    );
  });

  it('applies the file limit after filtering', () => {
    const files = [...Array.from({ length: 5 }, (_, index) => picked(`p/node_modules/${index}.js`)), picked('p/a.ts')];

    expect(pickFolderFiles(files, 2).kind).toBe('ok');
    expect(pickFolderFiles([picked('p/a'), picked('p/b'), picked('p/c')], 2)).toEqual({ kind: 'too-many', count: 3 });
  });

  it('reports an empty pick, including entries with no path inside the folder', () => {
    expect(pickFolderFiles([])).toEqual({ kind: 'empty' });
    expect(pickFolderFiles([picked('lonely.txt'), picked('p/.DS_Store')])).toEqual({ kind: 'empty' });
  });

  it('strips only the chosen folder from paths', () => {
    expect(pathInFolder(picked('p/src/a/b.ts'))).toBe('src/a/b.ts');
  });
});

describe('tooManyFilesMessage', () => {
  it('names both counts', () => {
    expect(tooManyFilesMessage(1200, 1000)).toContain('1,200 files');
    expect(tooManyFilesMessage(1200, 1000)).toContain('fewer than 1,000 files');
  });
});
