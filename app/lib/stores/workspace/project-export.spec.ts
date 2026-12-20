import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { archiveBaseName, collectExportFiles } from './project-export';
import { firstFilePath, resolveProjectPath, toggleMember } from './project-paths';
import type { FileMap } from '~/lib/common/file-tree';

describe('archiveBaseName', () => {
  it('lowercases, joins words with underscores and adds a 6-character suffix', () => {
    expect(archiveBaseName('My Shop  App', 0x7fffffff)).toMatch(/^my_shop_app_[0-9a-z]{6}$/);
    expect(archiveBaseName(undefined, 1)).toBe('project_1');
    expect(archiveBaseName('   ', 1)).toBe('project_1');
  });
});

describe('collectExportFiles', () => {
  const files: FileMap = {
    '/home/project/src': { type: 'folder' },
    '/home/project/src/a.ts': { type: 'file', content: 'a', isBinary: false },
    '/home/project/logo.png': { type: 'file', content: '', isBinary: true },
    '/home/project/upload.bin': { type: 'file', content: btoa('\u0001\u0002'), isBinary: true },
    '/home/project/lost.bin': { type: 'file', content: '', isBinary: true },
  };

  it('keeps text, reads binaries from the runtime and falls back to stored base64', async () => {
    const readBytes = vi.fn(async (relativePath: string) => {
      if (relativePath === 'logo.png') {
        return new Uint8Array([9]);
      }

      throw new Error('missing');
    });

    const exported = await collectExportFiles(files, readBytes);

    expect(exported).toEqual([
      { relativePath: 'src/a.ts', content: 'a' },
      { relativePath: 'logo.png', content: new Uint8Array([9]) },
      { relativePath: 'upload.bin', content: new Uint8Array([1, 2]) },
    ]);
    expect(readBytes).not.toHaveBeenCalledWith('src/a.ts');
  });
});

describe('project paths', () => {
  it('resolves relative and absolute action paths inside the working directory', () => {
    expect(resolveProjectPath('/home/project', 'src/App.tsx')).toBe('/home/project/src/App.tsx');
    expect(resolveProjectPath('/home/project', '/home/project/./a/../b.ts')).toBe('/home/project/b.ts');
  });

  it('refuses any path that escapes the working directory', () => {
    const segment = fc.stringMatching(/^[a-z]{1,6}$/);

    fc.assert(
      fc.property(fc.array(segment, { maxLength: 3 }), segment, (inside, name) => {
        const escaping = [...inside.map(() => '..'), '..', name].join('/');
        expect(() => resolveProjectPath('/home/project', escaping)).toThrow(/leaves the project folder/);
      }),
    );

    expect(() => resolveProjectPath('/home/project', '/etc/passwd')).toThrow(/leaves the project folder/);
  });

  it('finds the first file and toggles set membership without needless copies', () => {
    expect(firstFilePath({ '/a': { type: 'folder' }, '/a/b': { type: 'file', content: '', isBinary: false } })).toBe(
      '/a/b',
    );
    expect(firstFilePath({})).toBeUndefined();

    const set = new Set(['a']);
    expect(toggleMember(set, 'a', true)).toBe(set);
    expect(toggleMember(set, 'b', false)).toBe(set);
    expect([...toggleMember(set, 'b', true)]).toEqual(['a', 'b']);
    expect([...toggleMember(set, 'a', false)]).toEqual([]);
  });
});
