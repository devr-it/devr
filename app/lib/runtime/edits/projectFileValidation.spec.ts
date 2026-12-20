import * as fc from 'fast-check';
import { it as scenario, describe as group, expect } from 'vitest';
import * as validation from './projectFileValidation';

const { getFileRevision: revisionOf, checkProjectSource: vet } = validation;

const EMPTY_SHA = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/* A tsx list where the cast's closing brace lands before `.map(` (spread over two rows). */
const splitRowList = [
  'export function Tasks() {',
  '  return (',
  '    <ol>',
  "      {[['a', 'Alpha'], ['b', 'Beta']] as const}.map(",
  '        ([key, title]) => <li key={key}>{title}</li>',
  '      )}',
  '    </ol>',
  '  );',
  '}',
  '',
].join('\n');

const splitRowRepaired = splitRowList.replace(
  "{[['a', 'Alpha'], ['b', 'Beta']] as const}.map(",
  "{([['a', 'Alpha'], ['b', 'Beta']] as const).map(",
);

/* The same mistake with the arrow on the very row of the cast. */
const sameRowList = [
  'export const Chips = () => (',
  '  <div>',
  "    {['x', 'y', 'z'] as const}.map((chip) => <span key={chip}>{chip}</span>)}",
  '  </div>',
  ');',
  '',
].join('\n');

const sameRowRepaired = sameRowList.replace("{['x', 'y', 'z'] as const}.map(", "{(['x', 'y', 'z'] as const).map(");

group('getFileRevision', () => {
  scenario('hashes the empty string to the well-known SHA-256 digest', async () => {
    expect(await revisionOf('')).toBe(EMPTY_SHA);
  });

  scenario('yields 64 lowercase hex digits and is stable per input', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ maxLength: 80 }), async (text) => {
        const first = await revisionOf(text);
        expect(first).toMatch(/^[0-9a-f]{64}$/);
        expect(await revisionOf(text)).toBe(first);
      }),
      { numRuns: 40 },
    );
  });

  scenario('tells apart texts that differ only by a carriage return', async () => {
    const unixStyle = await revisionOf('row one\nrow two\n');
    const dosStyle = await revisionOf('row one\r\nrow two\r\n');
    expect(unixStyle).not.toBe(dosStyle);
  });
});

group('checkProjectSource', () => {
  scenario.each(['notes.md', 'theme.css', 'data.json', 'index.html', 'Makefile'])(
    'hands %s back untouched even when it is not code',
    async (name) => {
      const junk = '<<< ) unbalanced ( {{';
      expect(await vet(name, junk)).toStrictEqual({ content: junk });
    },
  );

  scenario.each([
    ['widget.ts', 'export const total: number = 3 + 4;\n'],
    ['Screen.tsx', 'export default function Screen() {\n  return <section>ok</section>;\n}\n'],
    ['helper.js', 'export function twice(n) { return n * 2; }'],
    ['View.jsx', 'export const View = () => <article>hey</article>;'],
    ['loader.mjs', 'export default async () => 42;'],
    ['legacy.cjs', 'module.exports.ready = true;'],
    ['types.mts', 'export type Pair = [string, number];'],
    ['config.cts', 'const level: string = "info";\nexport = level;'],
  ])('accepts a parsable %s and keeps its exact text', async (name, source) => {
    expect(await vet(name, source)).toStrictEqual({ content: source });
  });

  scenario('explains the missing line breaks when a module arrives on one physical line', async () => {
    const flattened = "import { Star } from 'lucide-react' export const Rating = () => null;";
    await expect(vet('src/Rating.tsx', flattened)).rejects.toThrow(/File was not saved\..*a line of its own/);
  });

  scenario('names the path and gives general advice for an ordinary syntax error', async () => {
    const attempt = vet('pages/Home.tsx', 'export const Home = () => <div>\n');
    await expect(attempt).rejects.toThrow(/^Syntax check failed for pages\/Home\.tsx: /);
    await expect(vet('pages/Home.tsx', 'export const Home = () => <div>\n')).rejects.toThrow(/line breaks included\.$/);
  });

  scenario.each([
    ['LF', '\n'],
    ['CRLF', '\r\n'],
  ])('repairs a split-row early-closed map brace and keeps %s endings', async (_label, eol) => {
    const outcome = await vet('Tasks.tsx', splitRowList.replace(/\n/g, eol), { repairJsxMap: true });
    expect(outcome.content).toBe(splitRowRepaired.replace(/\n/g, eol));
    expect(outcome.sourceRepair).toMatch(/\.map\(\) together into one JSX expression/);
  });

  scenario('repairs the variant where the arrow sits on the same row as the cast', async () => {
    const outcome = await vet('Chips.tsx', sameRowList, { repairJsxMap: true });
    expect(outcome).toStrictEqual({ content: sameRowRepaired, sourceRepair: expect.any(String) });
  });

  scenario('only suggests the brace move when automatic repair is off', async () => {
    await expect(vet('Tasks.tsx', splitRowList)).rejects.toThrow(/as const\)\.map\(item => \.\.\.\)/);
  });

  scenario('refuses the repair when the file still fails to parse afterwards', async () => {
    const stillBroken = `${splitRowList}export const dangling = (;\n`;
    await expect(vet('Tasks.tsx', stillBroken, { repairJsxMap: true })).rejects.toThrow(/was not saved/);
  });
});
