import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createCodeFenceState, isCommandBlock, rewriteCodeFences, toProjectPath } from './code-fence-actions';
import { parseAttributes, partialSuffixLength, scanLiteral, scanOpenTag } from './devr-markup';
import { WORK_DIR } from '~/utils/constants';

describe('toProjectPath', () => {
  it.each([
    ['src/App.tsx', `${WORK_DIR}/src/App.tsx`],
    ['./src/App.tsx', `${WORK_DIR}/src/App.tsx`],
    ['/src/App.tsx', `${WORK_DIR}/src/App.tsx`],
    ['`src/App.tsx`', `${WORK_DIR}/src/App.tsx`],
    ['src\\App.tsx', `${WORK_DIR}/src/App.tsx`],
    [`${WORK_DIR}/package.json`, `${WORK_DIR}/package.json`],
    ['tests/app.spec.ts', `${WORK_DIR}/tests/app.spec.ts`],
    ['test.js', `${WORK_DIR}/test.js`],
  ])('maps %j into the project', (mentioned, expected) => {
    expect(toProjectPath(mentioned)).toBe(expected);
  });

  it.each([
    'Makefile',
    'v1.2',
    '../outside.js',
    'src/../../etc/passwd',
    'my file.js',
    'temp/x.js',
    'tmp/x.js',
    'test/x.js',
    'example/x.js',
    'output/x.js',
    'app.js.orig',
    'notes.bak',
    'code_1.sh',
    'untitled2.ts',
    'demo.html',
  ])('rejects %j', (mentioned) => {
    expect(toProjectPath(mentioned)).toBeUndefined();
  });
});

describe('isCommandBlock', () => {
  it.each(['npm install', 'npx vite --port 3000', 'cd app && pnpm i', 'export PORT=3000', '  ls\n\n  pwd  '])(
    'treats %j as commands',
    (body) => {
      expect(isCommandBlock(body)).toBe(true);
    },
  );

  it.each([
    '',
    '# only a comment',
    '#!/bin/sh\nls',
    'for f in *; do echo $f; done',
    'X=1',
    'source .env',
    '{',
    '> out',
  ])('treats %j as not commands', (body) => {
    expect(isCommandBlock(body)).toBe(false);
  });
});

describe('rewriteCodeFences', () => {
  it('only ever extends its output as the message grows', () => {
    const text = fc.stringMatching(/^[a-z`:/.\n]{0,80}$/);

    fc.assert(
      fc.property(text, fc.uniqueArray(fc.integer({ min: 0, max: 80 }), { maxLength: 10 }), (input, cuts) => {
        const state = createCodeFenceState();

        let previous = '';

        for (const cut of [...cuts].sort((a, b) => a - b)) {
          const output = rewriteCodeFences(state, input.slice(0, cut), false);
          expect(output.startsWith(previous)).toBe(true);
          previous = output;
        }

        const final = rewriteCodeFences(state, input, true);

        expect(final.startsWith(previous)).toBe(true);
        expect(final).toBe(rewriteCodeFences(createCodeFenceState(), input, true));
      }),
    );
  });

  it('leaves text without code blocks unchanged', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[^`]{0,60}$/), (input) => {
        expect(rewriteCodeFences(createCodeFenceState(), input, false)).toBe(input);
      }),
    );
  });
});

describe('Devr markup scanning', () => {
  it('tells a complete tag from one still arriving and from other text', () => {
    expect(scanOpenTag('<devrAction type="file">x', 0, 'devrAction')).toMatchObject({ kind: 'tag', end: 24 });
    expect(scanOpenTag('<devrAct', 0, 'devrAction')).toEqual({ kind: 'pending' });
    expect(scanOpenTag('<devrAction', 0, 'devrAction')).toEqual({ kind: 'pending' });
    expect(scanOpenTag('<devrAction title="a>', 0, 'devrAction')).toEqual({ kind: 'pending' });
    expect(scanOpenTag('<devrActions>', 0, 'devrAction')).toEqual({ kind: 'none' });
    expect(scanOpenTag('<div>', 0, 'devrAction')).toEqual({ kind: 'none' });
  });

  it('matches literals at a position', () => {
    expect(scanLiteral('ab</x>', 2, '</x>')).toBe('match');
    expect(scanLiteral('ab</', 2, '</x>')).toBe('pending');
    expect(scanLiteral('ab<y', 2, '</x>')).toBe('none');
  });

  it('measures a closing tag that is still arriving', () => {
    expect(partialSuffixLength('abc</devrAc', '</devrAction>')).toBe(8);
    expect(partialSuffixLength('abc', '</devrAction>')).toBe(0);
    expect(partialSuffixLength('abc</devrAction>', '</devrAction>')).toBe(0);
  });

  it('reads attributes case-insensitively, keeping the first of duplicates', () => {
    const attributes = parseAttributes(' filePath="a" FILEPATH="b" type=\'file\' n=1');

    expect([...attributes]).toEqual([
      ['filepath', 'a'],
      ['type', 'file'],
      ['n', '1'],
    ]);
  });
});
