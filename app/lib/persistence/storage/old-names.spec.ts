import { describe, expect, it } from 'vitest';
import { renameOldFiles } from './old-names';
import { OLD_NAME as OLD } from '~/lib/common/old-name';

const at = (name: string) => `/home/project/${name}`;
const file = (content: string, isBinary = false) => ({ type: 'file' as const, content, isBinary });

const project = () => ({
  [at(`${OLD}.md`)]: file('# Orders\n\n## Tasks\n- [ ] List\n'),
  [at(`${OLD}-loc.ts`)]: file(
    `export default function ${OLD}Loc() { return { name: '${OLD}-loc', a: 'data-${OLD}-loc' } }`,
  ),
  [at('vite.config.ts')]: file(`import ${OLD}Loc from './${OLD}-loc'\nexport default { plugins: [${OLD}Loc] }\n`),
  [at('tsconfig.json')]: file(`{ "include": ["src", "vite.config.ts", "${OLD}-loc.ts"] }`),
  [at('package.json')]: file(`{\n  "name": "${OLD}-react-app",\n  "dependencies": { "react": "18" }\n}\n`),
  [at('src')]: { type: 'folder' as const },
  [at('src/app.css')]: file(`[data-${OLD}-use] { color: red }`),
  [at('src/Port.tsx')]: file(`export const title = 'The ${OLD} by the sea';`),
  [at('logo.png')]: file('AAAA', true),
});

const text = (files: Record<string, unknown>, name: string) => (files[at(name)] as { content?: string })?.content;

describe('renameOldFiles', () => {
  it('brings an old project up to date', () => {
    const { files, removed } = renameOldFiles(project());

    expect(removed).toEqual([at(`${OLD}.md`), at(`${OLD}-loc.ts`)]);
    expect(text(files, 'devr.md')).toBe('# Orders\n\n## Tasks\n- [ ] List\n');
    expect(text(files, 'devr-loc.ts')).toBe(
      "export default function devrLoc() { return { name: 'devr-loc', a: 'data-devr-loc' } }",
    );
    expect(text(files, 'vite.config.ts')).toBe(
      "import devrLoc from './devr-loc'\nexport default { plugins: [devrLoc] }\n",
    );
    expect(text(files, 'tsconfig.json')).toContain('"devr-loc.ts"');
    expect(text(files, 'package.json')).toContain('"name": "devr-react-app"');
    expect(text(files, 'src/app.css')).toBe('[data-devr-use] { color: red }');
  });

  it('leaves the app’s own words, folders and binary files alone', () => {
    const before = project();
    const { files } = renameOldFiles(before);

    for (const name of ['src/Port.tsx', 'src', 'logo.png']) {
      expect(files[at(name) as keyof typeof files]).toBe(before[at(name) as keyof typeof before]);
    }
  });

  it('does not change its input, and changes nothing the second time', () => {
    const before = project();
    const once = renameOldFiles(before);
    const twice = renameOldFiles(once.files);

    expect(before).toEqual(project());
    expect(twice.files).toBe(once.files);
    expect(twice.removed).toEqual([]);
  });

  it('keeps both notes when both files exist, once each', () => {
    const both = { [at('devr.md')]: file('# New\n'), [at(`${OLD}.md`)]: file('# Old\n- kept\n') };
    const once = renameOldFiles(both).files;

    expect(text(once, 'devr.md')).toBe('# New\n\n# Old\n- kept\n');
    expect(once).not.toHaveProperty([at(`${OLD}.md`)]);

    // The old file turns up again (a sandbox that kept it): nothing is added twice.
    const again = renameOldFiles({ ...once, [at(`${OLD}.md`)]: file('# Old\n- kept\n') });
    expect(again.files).toEqual(once);
    expect(again.removed).toEqual([at(`${OLD}.md`)]);
  });

  it('keeps an old note it cannot merge', () => {
    const files = { [at('devr.md')]: { type: 'folder' as const }, [at(`${OLD}.md`)]: file('mine') };

    expect(renameOldFiles(files).files).toBe(files);
  });

  it('keeps a changed old plugin beside the new one, and uses the new one', () => {
    const files = {
      [at('devr-loc.ts')]: file('export default 1'),
      [at(`${OLD}-loc.ts`)]: file('export default 2 // mine'),
      [at('vite.config.ts')]: file(`import stamp from './${OLD}-loc'`),
    };

    const once = renameOldFiles(files);

    expect(once.removed).toEqual([]);
    expect(text(once.files, `${OLD}-loc.ts`)).toBe('export default 2 // mine');
    expect(text(once.files, 'devr-loc.ts')).toBe('export default 1');
    expect(text(once.files, 'vite.config.ts')).toBe("import stamp from './devr-loc'");
    expect(renameOldFiles(once.files).files).toBe(once.files);
  });

  it('does not point vite.config at a file that is not there', () => {
    const files = { [at('vite.config.ts')]: file(`import stamp from './${OLD}-loc'`) };

    expect(renameOldFiles(files).files).toBe(files);
  });

  it('handles paths relative to the project', () => {
    const { files, removed } = renameOldFiles<Record<string, ReturnType<typeof file>>>({ [`${OLD}.md`]: file('x') });

    expect(files).toEqual({ 'devr.md': file('x') });
    expect(removed).toEqual([`${OLD}.md`]);
  });
});
