import { readFileSync } from 'node:fs';
import { transformSync } from '@babel/core';
import { describe, expect, it } from 'vitest';
import { elementAtLoc, parseLoc } from './jsx-source';

/*
 * The dev-only Babel plugin the Vite starters use to stamp source locations
 * (templates/*\/devr-loc.ts). Every stamp must point exactly at the "<"
 * of its element, which is what the visual editor's source edits rely on.
 */

// The plugin lives in the starters (templates/ is outside the app's import paths).
const pluginUrl = new URL('../../../templates/react/devr-loc.ts', import.meta.url).href;
const { default: devrLoc } = (await import(/* @vite-ignore */ pluginUrl)) as { default: () => object };

const CWD = '/home/project';

function stamp(code: string, filename = `${CWD}/src/App.tsx`) {
  const result = transformSync(code, {
    filename,
    cwd: CWD,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ['jsx', 'typescript'] },
    plugins: [devrLoc],
  });

  return result?.code ?? '';
}

const SOURCE = `import { Sparkles } from 'lucide-react';

export default function App<T,>({ items }: { items: T[] }) {
  return (
    <>
      <main className="p-6">
        <h1 className="text-2xl">Hello</h1>
        {items.length > 1 && <Sparkles className="h-4" />}
        <React.Fragment><span>a</span></React.Fragment>
        <Fragment><b>b</b></Fragment>
        <ThemeProvider><i data-devr-loc="kept">c</i></ThemeProvider>
        <motion.div layout />
      </main>
    </>
  );
}
`;

describe('devr-loc Babel plugin', () => {
  const output = stamp(SOURCE);

  it('stamps HTML elements with file:line:col of their "<"', () => {
    const stamps = [...output.matchAll(/"data-devr-loc": "([^"]+)"|data-devr-loc="([^"]+)"/g)].map(
      (match) => match[1] ?? match[2],
    );

    expect(stamps).toContain('src/App.tsx:6:7');
    expect(stamps).toContain('src/App.tsx:7:9');

    for (const value of stamps.filter((value) => value !== 'kept')) {
      const loc = parseLoc(value)!;
      const element = elementAtLoc(SOURCE, loc);
      expect(element, value).not.toBeNull();
    }
  });

  it('stamps where components are used, but not fragments or providers', () => {
    expect(output).toMatch(/<Sparkles data-devr-use="src\/App\.tsx:8:30"/);
    expect(output).toMatch(/<motion\.div data-devr-use="src\/App\.tsx:12:9"/);
    expect(output).toMatch(/<React\.Fragment>/);
    expect(output).toMatch(/<Fragment>/);
    expect(output).toMatch(/<ThemeProvider>/);
  });

  it('puts the stamp first, so props passed on from an instance win', () => {
    expect(output).toMatch(/<h1 data-devr-loc="src\/App\.tsx:7:9" className="text-2xl">/);
  });

  it('keeps an existing stamp and leaves dependencies alone', () => {
    expect(output).toContain('data-devr-loc="kept"');
    expect(output.match(/data-devr-loc="kept"/g)).toHaveLength(1);
    expect(stamp(SOURCE, `${CWD}/node_modules/lib/App.tsx`)).not.toContain('node_modules/lib');
  });

  it('skips 3D scenes, whose elements take every prop as an object property', () => {
    expect(
      stamp(`import { Canvas } from '@react-three/fiber';\nconst A = () => <mesh><boxGeometry /></mesh>;`),
    ).not.toContain('data-devr');
  });

  it('is the same file in every Vite React starter, and only runs in development', () => {
    const plugin = readFileSync(new URL('../../../templates/react/devr-loc.ts', import.meta.url), 'utf8');

    for (const starter of ['react', 'node', 'fastapi']) {
      expect(readFileSync(new URL(`../../../templates/${starter}/devr-loc.ts`, import.meta.url), 'utf8')).toBe(plugin);

      const config = readFileSync(new URL(`../../../templates/${starter}/vite.config.ts`, import.meta.url), 'utf8');
      expect(config).toContain("plugins: command === 'serve' ? [devrLoc] : []");
    }
  });
});
