import { describe, expect, it } from 'vitest';
import {
  CONTEXT_BUFFER_SLOTS,
  loadedContextFiles,
  parseBufferUpdate,
  pickIncludedFiles,
  selectablePaths,
  selectionSystemPrompt,
  selectionUserPrompt,
  toProjectAbsolute,
  toProjectRelative,
  updatedBuffer,
} from './context-buffer';
import type { FileMap } from '~/lib/common/file-tree';

const file = (content: string) => ({ type: 'file' as const, content, isBinary: false });

const files: FileMap = {
  '/home/project/src/App.tsx': file('app'),
  '/home/project/src/api.ts': file('api'),
  '/home/project/node_modules/react/index.js': file('react'),
  '/home/project/package-lock.json': file('{}'),
  '/home/project/dist/out.js': file('built'),
  '/home/project/server.log': file('log'),
  '/home/project/src': { type: 'folder' as const },
};

describe('project paths', () => {
  it('converts between relative and absolute project paths', () => {
    expect(toProjectRelative('/home/project/src/a.ts')).toBe('src/a.ts');
    expect(toProjectRelative('src/a.ts')).toBe('src/a.ts');
    expect(toProjectAbsolute('src/a.ts')).toBe('/home/project/src/a.ts');
    expect(toProjectAbsolute('/home/project/src/a.ts')).toBe('/home/project/src/a.ts');
  });

  it('offers project files but not dependencies, build output, lock files or logs', () => {
    expect(selectablePaths(files)).toEqual([
      '/home/project/src/App.tsx',
      '/home/project/src/api.ts',
      '/home/project/src',
    ]);
  });

  it('finds the files a previous turn loaded, keyed relative', () => {
    expect(loadedContextFiles(files, ['src/api.ts', 'missing.ts'])).toEqual({ 'src/api.ts': file('api') });
  });
});

describe('reading the side model answer', () => {
  it('reads include and exclude lines inside the block', () => {
    const answer = `Sure!
<updateContextBuffer>
  <includeFile path="src/App.tsx"/>
  <excludeFile path="src/old.ts"/>
  <includeFile  path="src/api.ts" />
</updateContextBuffer>`;

    expect(parseBufferUpdate(answer)).toEqual({ include: ['src/App.tsx', 'src/api.ts'], exclude: ['src/old.ts'] });
  });

  it('accepts an empty block and refuses an answer without one', () => {
    expect(parseBufferUpdate('<updateContextBuffer></updateContextBuffer>')).toEqual({ include: [], exclude: [] });
    expect(parseBufferUpdate('<includeFile path="src/App.tsx"/>')).toBeNull();
  });
});

describe('picking files', () => {
  const selectable = selectablePaths(files);

  it('returns only offered files that are not loaded yet, keyed as the model wrote them', () => {
    const picked = pickIncludedFiles({
      include: ['src/App.tsx', '/home/project/src/api.ts', 'src/secret.env', 'node_modules/react/index.js'],
      files,
      selectable,
      alreadyLoaded: [],
    });

    expect(picked.files).toEqual({ 'src/App.tsx': file('app'), '/home/project/src/api.ts': file('api') });
    expect(picked.unknown).toEqual(['src/secret.env', 'node_modules/react/index.js']);
  });

  it('skips files already in the buffer', () => {
    expect(
      pickIncludedFiles({ include: ['src/App.tsx'], files, selectable, alreadyLoaded: ['src/App.tsx'] }).files,
    ).toEqual({});
    expect(
      pickIncludedFiles({ include: ['/home/project/src/App.tsx'], files, selectable, alreadyLoaded: ['src/App.tsx'] })
        .files,
    ).toEqual({});
  });
});

describe('updatedBuffer', () => {
  it('keeps loaded files that are not excluded and adds the new picks', () => {
    const loaded = { 'src/App.tsx': file('app'), 'src/api.ts': file('api') };

    expect(updatedBuffer(loaded, ['/home/project/src/api.ts'], { 'src/new.ts': file('new') })).toEqual({
      'src/App.tsx': file('app'),
      'src/new.ts': file('new'),
    });
    expect(updatedBuffer(loaded, [], {})).toEqual(loaded);
  });
});

describe('prompts', () => {
  it('lists the files, the buffer and the answer format', () => {
    const system = selectionSystemPrompt(['/home/project/src/App.tsx'], 'BUFFER');

    expect(system).toContain('- /home/project/src/App.tsx');
    expect(system).toContain('BUFFER');
    expect(system).toContain('<updateContextBuffer>');
  });

  it('carries the summary, the request and the slot count', () => {
    const user = selectionUserPrompt('they built a todo app', 'add due dates');

    expect(user).toContain('they built a todo app');
    expect(user).toContain('add due dates');
    expect(user).toContain(`At most ${CONTEXT_BUFFER_SLOTS} files`);
  });
});
