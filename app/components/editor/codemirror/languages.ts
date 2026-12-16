/*
 * Syntax highlighting for the editor. Each grammar is a separate chunk that is
 * fetched the first time a file of that kind is opened.
 */
import { LanguageDescription, type LanguageSupport } from '@codemirror/language';

type GrammarLoader = () => Promise<LanguageSupport>;

const js = (options?: { jsx?: boolean; typescript?: boolean }): GrammarLoader => {
  return async () => (await import('@codemirror/lang-javascript')).javascript(options);
};

const sass = (indented: boolean): GrammarLoader => {
  return async () => (await import('@codemirror/lang-sass')).sass({ indented });
};

/** Label shown by CodeMirror, the file extensions it covers, and how to fetch it. */
const GRAMMARS: Array<[label: string, extensions: string[], load: GrammarLoader]> = [
  ['VUE', ['vue'], async () => (await import('@codemirror/lang-vue')).vue()],
  ['TS', ['ts'], js({ typescript: true })],
  ['JS', ['js', 'mjs', 'cjs'], js()],
  ['TSX', ['tsx'], js({ jsx: true, typescript: true })],
  ['JSX', ['jsx'], js({ jsx: true })],
  ['HTML', ['html'], async () => (await import('@codemirror/lang-html')).html()],
  ['CSS', ['css'], async () => (await import('@codemirror/lang-css')).css()],
  ['SASS', ['sass'], sass(true)],
  ['SCSS', ['scss'], sass(false)],
  ['JSON', ['json'], async () => (await import('@codemirror/lang-json')).json()],
  ['Markdown', ['md'], async () => (await import('@codemirror/lang-markdown')).markdown()],
  ['Wasm', ['wat'], async () => (await import('@codemirror/lang-wast')).wast()],
  ['Python', ['py'], async () => (await import('@codemirror/lang-python')).python()],
  ['C++', ['cpp'], async () => (await import('@codemirror/lang-cpp')).cpp()],
];

export const supportedLanguages: LanguageDescription[] = GRAMMARS.map(([name, extensions, load]) =>
  LanguageDescription.of({ name, extensions, load }),
);

/** The grammar entry for a file name, without loading it. */
export function findLanguage(fileName: string): LanguageDescription | undefined {
  return LanguageDescription.matchFilename(supportedLanguages, fileName) ?? undefined;
}

/** Loads the grammar for a file name; undefined for kinds the editor shows as plain text. */
export async function getLanguage(fileName: string): Promise<LanguageSupport | undefined> {
  const match = findLanguage(fileName);
  return match ? match.load() : undefined;
}
