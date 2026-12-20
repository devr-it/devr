import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { projectWritePath, readNativeCallBlock, readXmlCallBlock, unescapeText } from './text-tool-call-args';

describe('project write paths', () => {
  it.each([
    ['src/a.ts', '/home/project/src/a.ts'],
    ['/home/project/src/a.ts', '/home/project/src/a.ts'],
    ['./src//b.ts', '/home/project/src/b.ts'],
    ['src\\win\\c.ts', '/home/project/src/win/c.ts'],
  ])('keeps %s inside the project as %s', (raw, expected) => {
    expect(projectWritePath(raw)).toBe(expected);
  });

  it.each(['', '   ', '/etc/passwd', '../secret', 'src/../../x', 'src/a b.ts', 'src/$(rm).ts', '/home/project/'])(
    'refuses %o',
    (raw) => {
      expect(projectWritePath(raw)).toBeUndefined();
    },
  );

  it('never leaves the project folder, whatever the input (property)', () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const path = projectWritePath(raw);

        if (path !== undefined) {
          expect(path.startsWith('/home/project/')).toBe(true);
          expect(path.split('/')).not.toContain('..');
        }
      }),
    );
  });
});

describe('native blocks', () => {
  it('reads several strict calls with either quote and either key name', () => {
    expect(
      readNativeCallBlock(`[write(path="a.txt", content="A\\tB"), write( filePath = 'b.txt' , content = 'it\\'s' )]`),
    ).toEqual([
      { filePath: '/home/project/a.txt', content: 'A\tB' },
      { filePath: '/home/project/b.txt', content: "it's" },
    ]);
  });

  it('ignores unknown arguments', () => {
    expect(readNativeCallBlock('write(path="a.txt", mode="w", content="x")')).toEqual([
      { filePath: '/home/project/a.txt', content: 'x' },
    ]);
  });

  it('falls back to the last quote when the content holds unescaped quotes', () => {
    expect(readNativeCallBlock('write(path="a.html", content="<a href="x">go</a>")')).toEqual([
      { filePath: '/home/project/a.html', content: '<a href="x">go</a>' },
    ]);
  });

  it('drops a backslash a model put before the closing quote', () => {
    expect(readNativeCallBlock('write(path="a.txt", content="line\\n\\")')).toEqual([
      { filePath: '/home/project/a.txt', content: 'line\n' },
    ]);
  });

  it.each([
    'write(path="a.txt")',
    'write(content="x")',
    'write(path="../a", content="x")',
    'read(path="a.txt")',
    'write(path="a.txt", content="x"',
  ])('reads nothing from %s', (block) => {
    expect(readNativeCallBlock(block)).toEqual([]);
  });
});

describe('xml blocks', () => {
  it('reads JSON arguments under any function name', () => {
    expect(readXmlCallBlock('<function=create>{"file_path":"a.txt","code":"x"}</function>')).toEqual([
      { filePath: '/home/project/a.txt', content: 'x' },
    ]);
  });

  it('reads parameters of a write function, trimming one wrapping newline', () => {
    expect(
      readXmlCallBlock(
        '<function=File><parameter=FilePath>a.txt</parameter><parameter=body>\n\nx\n\n</parameter></function>',
      ),
    ).toEqual([{ filePath: '/home/project/a.txt', content: '\nx\n' }]);
  });

  it.each([
    '<function=write>{broken</function>',
    '<function=search><parameter=path>a</parameter><parameter=content>x</parameter></function>',
    '<function=write><parameter=path>/etc/x</parameter><parameter=content>x</parameter></function>',
    '<function=write>{"path":"a.txt"}</function>',
    'no function',
  ])('reads nothing from %s', (block) => {
    expect(readXmlCallBlock(block)).toEqual([]);
  });
});

describe('unescaping', () => {
  it('decodes known escapes, keeps unknown ones as the character, and a lone trailing backslash', () => {
    expect(unescapeText('a\\nb\\qc\\\\d\\')).toBe('a\nbqc\\d\\');
  });
});
