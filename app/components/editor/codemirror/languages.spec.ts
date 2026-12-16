import { describe, expect, it } from 'vitest';
import { findLanguage, getLanguage, supportedLanguages } from './languages';

describe('editor languages', () => {
  it.each([
    ['src/App.tsx', 'TSX'],
    ['index.ts', 'TS'],
    ['server.js', 'JS'],
    ['vite.config.mjs', 'JS'],
    ['rollup.config.cjs', 'JS'],
    ['Button.jsx', 'JSX'],
    ['App.vue', 'VUE'],
    ['index.html', 'HTML'],
    ['styles.css', 'CSS'],
    ['theme.sass', 'SASS'],
    ['theme.scss', 'SCSS'],
    ['package.json', 'JSON'],
    ['README.md', 'Markdown'],
    ['mod.wat', 'Wasm'],
    ['main.py', 'Python'],
    ['main.cpp', 'C++'],
  ])('matches %s to %s', (fileName, label) => {
    expect(findLanguage(fileName)?.name).toBe(label);
  });

  it('has no grammar for unknown kinds', async () => {
    expect(findLanguage('notes.txt')).toBeUndefined();
    expect(await getLanguage('Makefile')).toBeUndefined();
  });

  it('lists each label once', () => {
    const names = supportedLanguages.map((language) => language.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('loads a grammar on demand', async () => {
    const support = await getLanguage('a.json');
    expect(support?.language.name).toBe('json');
  });
});
