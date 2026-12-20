import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'sass-embedded';
import { beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const variablesFile = join(root, 'app/styles/variables.scss');

/* Prefixes owned by variables.scss; other custom properties (UnoCSS, editor, libraries) live elsewhere. */
const OWNED =
  /^--(devr-elements-(?!editor-)|sy-(accent|on-accent)|studio-|viz-|modern-scrollbar-|header-|chat-|workbench-)/;

const NOT_THEME_TOKENS = new Set([
  // Set at runtime by root.tsx / SplitHandle.tsx.
  '--chat-user-width',

  // Read by the terminal with an `|| undefined` fallback; xterm uses its default.
  '--devr-elements-terminal-cursorColorAccent',
  '--devr-elements-terminal-selection-textColor',
  '--devr-elements-terminal-selection-backgroundColorInactive',
]);

interface Rule {
  selectors: string[];
  nested: boolean;
  declarations: Map<string, string>;
}

function parseCss(css: string): Rule[] {
  const rules: Rule[] = [];
  const open: string[] = [];

  let text = '';

  for (const char of css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@charset[^;]*;/, '')) {
    if (char === '{') {
      open.push(text.trim());
      text = '';
    } else if (char === '}') {
      const selector = open.pop() ?? '';
      const declarations = new Map<string, string>();

      for (const part of text.split(';')) {
        const colon = part.indexOf(':');

        if (part.trim().startsWith('--') && colon > 0) {
          declarations.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim());
        }
      }

      rules.push({
        selectors: selector.split(',').map((s) => s.trim().replace(/["']/g, '')),
        nested: open.length > 0,
        declarations,
      });
      text = '';
    } else {
      text += char;
    }
  }

  return rules;
}

/** The custom properties :root ends up with for a theme (or no data-theme attribute), following specificity. */
function rootValues(rules: Rule[], theme?: 'light' | 'dark'): Map<string, string> {
  const base = new Map<string, string>();
  const themed = new Map<string, string>();

  for (const rule of rules.filter((r) => !r.nested)) {
    for (const selector of rule.selectors) {
      const target = selector === ':root' ? base : theme && selector === `:root[data-theme=${theme}]` ? themed : null;
      rule.declarations.forEach((value, name) => target?.set(name, value));
    }
  }

  return new Map([...base, ...themed]);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);

    if (entry.isDirectory()) {
      return sourceFiles(path);
    }

    return /\.(tsx?|s?css)$/.test(entry.name) && !/\.spec\.tsx?$/.test(entry.name) && path !== variablesFile
      ? [path]
      : [];
  });
}

const VAR_REFERENCE = /(?:var\(\s*|['"`])(--[\w-]*\w)(?![\w-]|\$\{)/g;

function addOwned(text: string, into: Set<string>) {
  for (const match of text.matchAll(VAR_REFERENCE)) {
    // The lookahead skips template prefixes such as `--x-${step}`; the loaded config below covers those.
    if (OWNED.test(match[1])) {
      into.add(match[1]);
    }
  }
}

/**
 * Every owned custom property the app or the UnoCSS config reads. App sources are
 * scanned as text; the config is loaded, so names it builds in code are seen as
 * the values it really produces.
 */
async function referencedNames(): Promise<Set<string>> {
  const names = new Set<string>();

  for (const file of sourceFiles(join(root, 'app'))) {
    addOwned(readFileSync(file, 'utf8'), names);
  }

  const config = (await import('../../uno.config')).default as { theme?: unknown; shortcuts?: unknown };
  addOwned(JSON.stringify([config.theme, config.shortcuts]), names);

  return names;
}

describe('variables.scss', () => {
  let rules: Rule[];
  let referenced: Set<string>;

  beforeAll(async () => {
    rules = parseCss(compile(variablesFile).css);
    referenced = await referencedNames();
  });

  it('finds the references it is meant to check', () => {
    expect(referenced.size).toBeGreaterThan(80);
    expect(referenced).toContain('--devr-elements-bg-depth-1');
    expect(referenced).toContain('--sy-accent-950');
    expect(referenced).toContain('--devr-elements-terminal-color-brightWhite');
  });

  it.each(['light', 'dark'] as const)('defines every referenced variable in the %s theme', (theme) => {
    const values = rootValues(rules, theme);

    const elsewhere = new Set(
      rules.filter((r) => !r.selectors.every((s) => s.startsWith(':root'))).flatMap((r) => [...r.declarations.keys()]),
    );

    const missing = [...referenced].filter(
      (name) => !NOT_THEME_TOKENS.has(name) && !values.has(name) && !elsewhere.has(name),
    );

    expect(missing).toEqual([]);
  });

  it('gives themed tokens different light and dark values', () => {
    const light = rootValues(rules, 'light');
    const dark = rootValues(rules, 'dark');

    expect(light.get('--devr-elements-bg-depth-1')).toBe("theme('colors.white')");
    expect(dark.get('--devr-elements-bg-depth-1')).toBe("theme('colors.gray.950')");
    expect(light.get('--sy-accent-500')).toBe('17 17 17');
    expect(dark.get('--sy-accent-500')).toBe('250 250 250');
    expect(light.get('--devr-elements-terminal-color-red')).toBe('#cd3131');
    expect(dark.get('--devr-elements-terminal-color-red')).toBe('#ff5c57');
    expect(dark.get('--studio-glass')).toBe('rgba(28, 28, 30, 0.72)');
  });

  it('falls back to dark colors but light elevation without a data-theme attribute', () => {
    const none = rootValues(rules);

    expect(none.get('--devr-elements-textPrimary')).toBe("theme('colors.white')");
    expect(none.get('--studio-shadow-sm')).toBe('0 1px 2px rgba(0, 0, 0, 0.04), 0 1px 1px rgba(0, 0, 0, 0.03)');
    expect(none.get('--viz-series-1')).toBe('#257de0');
  });

  it('only defines variables something reads', () => {
    const defined = new Set(rules.flatMap((r) => [...r.declarations.keys()]));

    const internal = new Set([
      '--studio-tabbar-height',
      '--studio-rail-width',
      '--toastify-color-progress-success',
      '--toastify-color-progress-error',
    ]);

    const unused = [...defined].filter((name) => !referenced.has(name) && !internal.has(name));

    expect(unused).toEqual([]);
  });
});
