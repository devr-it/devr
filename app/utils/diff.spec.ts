import { describe, expect, it } from 'vitest';
import { WORK_DIR } from './constants';
import { computeFileModifications, diffFiles, extractRelativePath } from './diff';

const file = (content: string) => ({ type: 'file' as const, content, isBinary: false });

describe('extractRelativePath', () => {
  it('strips the work directory', () => {
    expect(extractRelativePath(`${WORK_DIR}/src/index.js`)).toBe('src/index.js');
  });

  it('leaves other paths, and look-alike prefixes, alone', () => {
    expect(extractRelativePath('src/index.js')).toBe('src/index.js');
    expect(extractRelativePath(`${WORK_DIR}-old/a.js`)).toBe(`${WORK_DIR}-old/a.js`);
  });
});

describe('diffFiles', () => {
  it('is undefined for identical content', () => {
    expect(diffFiles('/a.ts', 'same\n', 'same\n')).toBeUndefined();
  });

  it('gives the hunks without the file header', () => {
    const diff = diffFiles('/a.ts', 'one\ntwo\n', 'one\nthree\n')!;

    expect(diff).not.toContain('--- /a.ts');
    expect(diff).not.toContain('+++ /a.ts');
    expect(diff).toContain('@@');
    expect(diff).toContain('-two');
    expect(diff).toContain('+three');
  });
});

describe('computeFileModifications', () => {
  const longFile = Array.from({ length: 40 }, (_, line) => `line ${line}`).join('\n');

  it('is undefined when nothing changed', () => {
    const files = { '/a.ts': file('x') };
    expect(computeFileModifications(files, new Map([['/a.ts', 'x']]))).toBeUndefined();
  });

  it('sends a diff for a small change to a long file', () => {
    const files = { '/a.ts': file(longFile.replace('line 20', 'line twenty')) };
    const changes = computeFileModifications(files, new Map([['/a.ts', longFile]]));

    expect(changes?.['/a.ts'].type).toBe('diff');
    expect(changes?.['/a.ts'].content).toContain('+line twenty');
  });

  it('sends the whole file when that is shorter than the diff', () => {
    const files = { '/a.ts': file('tiny') };
    expect(computeFileModifications(files, new Map([['/a.ts', longFile]]))).toEqual({
      '/a.ts': { type: 'file', content: 'tiny' },
    });
  });

  it('skips folders and files that no longer exist', () => {
    const files = { '/dir': { type: 'folder' as const } };

    const baselines = new Map([
      ['/dir', 'x'],
      ['/gone.ts', 'y'],
    ]);

    expect(computeFileModifications(files, baselines)).toBeUndefined();
  });
});
