import * as vt from 'vitest';
import { STARTER_TEMPLATES as registered } from './constants';
import * as starters from './selectStarterTemplate';
import { STACK_TEMPLATES } from '~/lib/team/build-brief';

const { describe, it, expect, vi } = vt;

vt.afterEach(() => vi.unstubAllGlobals());

type Choice = Parameters<typeof starters.selectStarterTemplate>[0];

/** Runs the starter choice for `message` and returns just the starter name. */
const starterFor = async (message: string, extra: Partial<Choice> = {}) =>
  (await starters.selectStarterTemplate({ message, ...extra })).template;

/** Replaces `fetch` with a stub that answers the template route with these files. */
function hostStarter(files: Array<{ path: string; content: string }>) {
  const withNames = files.map((entry) => ({ ...entry, name: entry.path.split('/').pop() }));
  const stub = vi.fn<typeof fetch>(async () => Response.json(withNames));
  vi.stubGlobal('fetch', stub);

  return stub;
}

const manifest = { path: 'package.json', content: '{"scripts":{"dev":"vite"}}' };
const nodeBrief = { app: 'React + Node', database: 'Postgres', reason: '' } as const;

describe('choosing a starter', () => {
  it('falls back to plain React when nothing else decides', async () => {
    const requests = ['Make a React kanban board', 'Explain how React hooks work', 'a quick script', ''];
    const picked = await Promise.all(requests.map((text) => starterFor(text)));

    expect(new Set(picked)).toEqual(new Set(['Vite React']));
  });

  it.each([
    ['Shop in Next.js', 'NextJS'],
    ['A blog using Astro', 'Basic Astro'],
    ['An Expo habit tracker', 'Expo App'],
    ['A SvelteKit dashboard', 'Sveltekit'],
    ['API with FastAPI', 'FastAPI'],
  ])('reads the framework out of "%s"', async (text, expected) => {
    expect(await starterFor(text)).toBe(expected);
  });

  it('works offline: no model call, no fetch', async () => {
    const network = hostStarter([]);

    await starterFor('Make a todo app', { model: 'm', provider: { name: 'OpenRouter', staticModels: [] } });

    expect(network).not.toHaveBeenCalled();
  });

  it.each([
    [nodeBrief, 'Full stack'],
    [{ app: 'React + FastAPI', database: 'Postgres', reason: '' }, 'FastAPI'],
    [{ app: 'React (no server)', database: 'None', reason: '' }, 'Vite React'],
  ] as const)('maps brief stack %o to its starter', async (stack, expected) => {
    expect(await starterFor('A team roadmap', { stack })).toBe(expected);
  });

  it('ranks start-screen stack over a named framework over the brief', async () => {
    expect(await starterFor('A blog in Astro', { stack: nodeBrief, chosenStack: 'fastapi' })).toBe('FastAPI');
    expect(await starterFor('A blog in Astro', { stack: nodeBrief })).toBe('Basic Astro');
    expect(await starterFor('A roadmap', { stack: nodeBrief, chosenStack: 'auto' })).toBe('Full stack');
  });

  it('derives a title of at most 100 characters', async () => {
    const long = await starters.selectStarterTemplate({ message: `  ${'x'.repeat(150)}  ` });
    const blank = await starters.selectStarterTemplate({ message: '   ' });

    expect(long.title).toHaveLength(100);
    expect(blank.title).toBe('Untitled Project');
  });

  it('can only land on a registered starter', () => {
    const known = registered.map(({ name }) => name);

    const reachable = [
      ...Object.values(STACK_TEMPLATES),
      'Full stack',
      'FastAPI',
      'Vite React',
      'NextJS',
      'Basic Astro',
    ];

    expect(reachable.filter((name) => !known.includes(name))).toEqual([]);
  });
});

describe('building the opening messages', () => {
  it('passes the starter guide and a build-now instruction to the model, which decides if building applies', async () => {
    hostStarter([manifest, { path: '.devr/prompt', content: '  Keep the starter structure.  ' }]);

    const { userMessage } = (await starters.getTemplates('Vite React', 'Kanban board'))!;

    expect(userMessage).toContain('<starter_guide name="Vite React">\nKeep the starter structure.\n</starter_guide>');

    for (const phrase of [
      'follow the starter guide above',
      'only asks a question',
      'Do not stop after a plan or ask whether to proceed',
      'start the app straight away, before changing anything',
      'Keep that dev server running for the whole build',
      'no made-up records',
    ]) {
      expect(userMessage).toContain(phrase);
    }

    expect(userMessage).not.toMatch(/STRICT|IMPORTANT|termination/);
  });

  it('writes every file and adds install + start steps', async () => {
    hostStarter([manifest]);

    const messages = (await starters.getTemplates('Vite React', 'Kanban board'))!;

    expect(messages.assistantMessage).toContain(
      '<devrArtifact id="imported-files" title="Kanban board" type="bundled">',
    );
    expect(messages.assistantMessage).toContain('<devrAction type="file" filePath="package.json">');
    expect(messages.setupMessage).toContain('<devrAction type="shell">npm install --no-audit --no-fund</devrAction>');
    expect(messages.setupMessage).toContain('<devrAction type="start">npm run dev</devrAction>');
    expect(messages.userMessage).not.toContain('starter_guide');
  });

  it('chooses title quoting that survives quotes and line breaks', async () => {
    hostStarter([manifest]);

    const doubleOnly = (await starters.getTemplates('Vite React', 'The "best" app'))!.assistantMessage;
    const mixed = (await starters.getTemplates('Vite React', `Ada's "app"\nline two`))!.assistantMessage;

    expect(doubleOnly).toContain(`title='The "best" app'`);
    expect(mixed).toContain('title="Ada\'s &quot;app&quot; line two"');
  });

  it('quotes paths safely and uses a default title', async () => {
    hostStarter([manifest, { path: 'src/say "hi".ts', content: 'x' }]);

    const imported = (await starters.getTemplates('Vite React'))!.assistantMessage;

    expect(imported).toContain(`filePath='src/say "hi".ts'`);
    expect(imported).toContain('title="Create initial files"');
  });

  it('leaves the setup message empty when there is nothing to install or run', async () => {
    hostStarter([{ path: 'notes.md', content: '# notes' }]);

    expect((await starters.getTemplates('Vite React'))!.setupMessage).toBe('');
  });
});
