import * as fc from 'fast-check';
import { it, expect, describe } from 'vitest';
import { getLanguageFromFilename as byFile, getLanguageFromExtension as byExt } from './getLanguageFromExtension';

const KNOWN: Array<[string, string]> = [
  ['js', 'javascript'],
  ['jsx', 'jsx'],
  ['ts', 'typescript'],
  ['tsx', 'tsx'],
  ['json', 'json'],
  ['html', 'html'],
  ['css', 'css'],
  ['py', 'python'],
  ['java', 'java'],
  ['rb', 'ruby'],
  ['cpp', 'cpp'],
  ['c', 'c'],
  ['cs', 'csharp'],
  ['go', 'go'],
  ['rs', 'rust'],
  ['php', 'php'],
  ['swift', 'swift'],
  ['md', 'plaintext'],
  ['sh', 'bash'],
];

describe('byExt', () => {
  it('names a highlighter for every supported extension, in any letter case', () => {
    for (const [ext, lang] of KNOWN) {
      expect(byExt(ext)).toBe(lang);
      expect(byExt(ext.toUpperCase())).toBe(lang);
    }
  });

  it('falls back to typescript for anything it does not know', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^zz[a-z0-9]{1,12}$/), (ext) => {
        expect(byExt(ext)).toBe('typescript');
      }),
      { examples: [[''], ['hasOwnProperty'], ['valueOf'], ['__proto__']] },
    );
  });
});

describe('byFile', () => {
  it.each([
    ['lib/app.JS', 'javascript'],
    ['lib.v2/rb', 'typescript'],
    ['lib\\tool.RB', 'ruby'],
    ['.rs', 'typescript'],
    ['Makefile', 'typescript'],
  ])('reads the extension of the last segment of %s', (filePath, lang) => {
    expect(byFile(filePath)).toBe(lang);
  });

  it('uses only the final extension of the last segment across separators and casing', () => {
    const seg = fc.stringMatching(/^[a-z][a-z0-9_]{0,8}$/);

    fc.assert(
      fc.property(seg, seg, fc.constantFrom(...KNOWN), fc.constantFrom('/', '\\'), (dir, base, [ext, lang], sep) => {
        const filePath = [dir, 'release.1.2', `${base}.min.${ext.toUpperCase()}`].join(sep);

        expect(byFile(filePath)).toBe(lang);
      }),
    );
  });
});
