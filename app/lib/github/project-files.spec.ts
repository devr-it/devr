import { describe, expect, it } from 'vitest';
import { projectFilesForPush } from './project-files';
import type { FileMap } from '~/lib/common/file-tree';

const file = (content: string, isBinary = false) => ({ type: 'file' as const, content, isBinary });

describe('projectFilesForPush', () => {
  it('keeps source files with paths relative to the project', () => {
    const files: FileMap = {
      '/home/project/package.json': file('{}'),
      '/home/project/src': { type: 'folder' },
      '/home/project/src/App.tsx': file('app'),
      '/home/project/public/logo.png': file('iVBORw0KGgo=', true),
      '/home/project/.env.example': file('KEY='),
      '/elsewhere/file.txt': file('outside'),
    };

    expect(projectFilesForPush(files).files).toEqual({
      'package.json': { content: '{}', encoding: 'utf-8' },
      'src/App.tsx': { content: 'app', encoding: 'utf-8' },
      'public/logo.png': { content: 'iVBORw0KGgo=', encoding: 'base64' },
      '.env.example': { content: 'KEY=', encoding: 'utf-8' },
    });
  });

  it('leaves out packages, build output, secrets and noise', () => {
    const files: FileMap = {
      '/home/project/node_modules/react/index.js': file('x'),
      '/home/project/server/node_modules/hono/index.js': file('x'),
      '/home/project/.git/HEAD': file('x'),
      '/home/project/dist/index.html': file('x'),
      '/home/project/.env': file('SECRET=1'),
      '/home/project/.env.local': file('SECRET=1'),
      '/home/project/.DS_Store': file('x'),
      '/home/project/npm-debug.log': file('x'),
      '/home/project/assets/unloaded.bin': file('', true),
      '/home/project/README.md': file('# hi'),
    };

    expect(Object.keys(projectFilesForPush(files).files)).toEqual(['README.md']);
  });

  it('reports files too large for GitHub', () => {
    const big = 'a'.repeat(10 * 1024 * 1024 + 1);
    const result = projectFilesForPush({ '/home/project/data.json': file(big), '/home/project/a.txt': file('a') });

    expect(Object.keys(result.files)).toEqual(['a.txt']);
    expect(result.skipped).toEqual(['data.json']);
  });
});
