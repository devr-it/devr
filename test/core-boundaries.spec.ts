import { readFileSync, readdirSync } from 'node:fs';
import { posix } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const domains = ['.server/llm', 'common', 'persistence', 'runtime', 'stores'];

const files = new Set(
  domains.flatMap((domain) =>
    readdirSync('app/lib/' + domain, { recursive: true, encoding: 'utf8' })
      .filter((name) => /\.tsx?$/.test(name) && !/\.(spec|test|d)\.tsx?$/.test(name))
      .map((name) => posix.join(domain, name.replaceAll('\\', '/'))),
  ),
);

/** Include type imports and re-exports, which can couple modules even when JS has no cycle. */
function dependencies(file: string) {
  const text = readFileSync('app/lib/' + file, 'utf8');
  const imports = ts.preProcessFile(text, true, false).importedFiles;
  const targets: string[] = [];

  for (const { fileName: name } of imports) {
    if (!name.startsWith('.') && !name.startsWith('~/lib/')) {
      continue;
    }

    const base = name.startsWith('.') ? posix.join(posix.dirname(file), name) : name.slice(6);

    const target = ['', '.ts', '.tsx', '/index.ts', '/index.tsx']
      .map((suffix) => base + suffix)
      .find((path) => files.has(path));

    if (target) {
      targets.push(target);
    }
  }

  return targets;
}

const graph = new Map(Array.from(files, (file) => [file, dependencies(file)]));

it('keeps core modules free of circular imports', () => {
  const visited = new Set<string>();
  const path: string[] = [];

  function visit(file: string) {
    if (path.includes(file)) {
      throw new Error([...path.slice(path.indexOf(file)), file].join(' -> '));
    }

    if (visited.has(file)) {
      return;
    }

    path.push(file);

    for (const target of graph.get(file) ?? []) {
      visit(target);
    }
    path.pop();
    visited.add(file);
  }

  for (const file of files) {
    visit(file);
  }
  expect(visited.size).toBeGreaterThan(0);
});

it('keeps storage and browser tools independent of the chat history hook', () => {
  for (const [file, imports] of graph) {
    if (file.startsWith('persistence/storage/') || file.startsWith('runtime/')) {
      expect(imports, file).not.toContain('persistence/history/useChatHistory.ts');
      expect(imports, file).not.toContain('persistence/index.ts');
    }
  }
});

it('keeps message contracts and model orchestration independent of browser and storage implementations', () => {
  for (const [file, imports] of graph) {
    if (!file.startsWith('common/') && !file.startsWith('.server/llm/')) {
      continue;
    }

    const implementationImports = imports.filter((target) => /^(?:runtime|stores|persistence)\//.test(target));
    expect(implementationImports, file).toEqual([]);
  }
});

it('keeps tool handlers independent of the browser workbench and preview stores', () => {
  for (const handler of ['commands', 'files', 'scope', '']) {
    const file = handler ? 'runtime/tools/projectMcp.' + handler + '.ts' : 'runtime/tools/projectMcp.ts';
    const targets = graph.get(file);
    expect(targets, file).toBeDefined();
    expect(
      targets?.filter((target) => target.startsWith('stores/')),
      file,
    ).toEqual([]);
  }
});
