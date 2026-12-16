import { describe, expect, it } from 'vitest';
import { STARTER_TIMEOUT_MESSAGE, starterErrorMessage, starterSnapshotFiles } from './starter-import';

describe('starterSnapshotFiles', () => {
  it('places files under the project folder with every parent folder listed', () => {
    expect(
      starterSnapshotFiles(
        [
          { path: 'package.json', content: '{}' },
          { path: 'src/components/App.tsx', content: 'app' },
        ],
        '/home/project',
      ),
    ).toEqual({
      '/home/project': { type: 'folder' },
      '/home/project/package.json': { type: 'file', content: '{}', isBinary: false },
      '/home/project/src': { type: 'folder' },
      '/home/project/src/components': { type: 'folder' },
      '/home/project/src/components/App.tsx': { type: 'file', content: 'app', isBinary: false },
    });
  });

  it('treats a leading slash as relative to the project', () => {
    expect(Object.keys(starterSnapshotFiles([{ path: '/a.txt', content: '' }], '/w'))).toEqual(['/w', '/w/a.txt']);
  });

  it('is empty for a template without files', () => {
    expect(starterSnapshotFiles([], '/w')).toEqual({});
  });
});

describe('starterErrorMessage', () => {
  it('reports a timeout over the abort error it caused', () => {
    expect(starterErrorMessage(new Error('The operation was aborted'), true)).toBe(STARTER_TIMEOUT_MESSAGE);
  });

  it('passes an error message through, with a fallback for anything else', () => {
    expect(starterErrorMessage(new Error('Nope'), false)).toBe('Nope');
    expect(starterErrorMessage('boom', false)).toBe('The starter project could not be created.');
    expect(starterErrorMessage(new Error(''), false)).toBe('The starter project could not be created.');
  });
});
