import { describe, expect, it, vi } from 'vitest';
import { bundledTemplateFiles, bundledTemplateName } from './starter-templates';
import { STARTER_TEMPLATES } from '~/utils/constants';

describe('bundled starter templates', () => {
  it('ships every starter offered in the template list', async () => {
    for (const template of STARTER_TEMPLATES) {
      const files = await bundledTemplateFiles(template.githubRepo);

      expect(files, template.githubRepo).not.toBeNull();
      expect(files!.some((file) => file.path === 'package.json')).toBe(true);
    }
  });

  it('carries the Devr guidance file', async () => {
    const files = (await bundledTemplateFiles('devr-it/template-react'))!;

    expect(files.find((file) => file.path === '.devr/prompt')?.content).toContain('React');
  });

  it('ships the full-stack starters with their deploy files and no lock files or dependencies', async () => {
    for (const repo of ['devr-it/template-node', 'devr-it/template-fastapi']) {
      const files = (await bundledTemplateFiles(repo))!;
      const paths = new Set(files.map((file) => file.path));

      for (const path of ['.devr/prompt', 'Dockerfile', 'railway.json', '.env.example']) {
        expect(paths.has(path), `${repo} ${path}`).toBe(true);
      }

      expect(JSON.parse(files.find((file) => file.path === 'railway.json')!.content).deploy.healthcheckPath).toBe(
        '/api/health',
      );
      expect(files.some((file) => /(^|\/)(node_modules|dist|__pycache__)\/|package-lock\.json$/.test(file.path))).toBe(
        false,
      );
    }

    const node = (await bundledTemplateFiles('devr-it/template-node'))!;
    const nodePrompt = node.find((file) => file.path === '.devr/prompt')!.content;

    expect(nodePrompt).toContain('PGlite');
    expect(nodePrompt).toContain('Never use localStorage');
    expect(node.some((file) => file.path === 'drizzle/meta/_journal.json')).toBe(true);

    const fastapi = (await bundledTemplateFiles('devr-it/template-fastapi'))!;
    expect(fastapi.find((file) => file.path === '.devr/prompt')!.content).toContain('Railway dev environment');
    expect(fastapi.some((file) => file.path === 'alembic/versions/0001_init.py')).toBe(true);
  });

  it('ships the same UI kit, design tokens and sign-in screen in the React, full-stack and FastAPI starters', async () => {
    const [react, node, fastapi] = await Promise.all(
      ['react', 'node', 'fastapi'].map(async (name) => {
        const files = (await bundledTemplateFiles(`devr-it/template-${name}`))!;
        return new Map(files.map((file) => [file.path, file.content]));
      }),
    );

    const kit = [...node.keys()].filter((path) => path.startsWith('src/components/ui/'));
    const shared = [...kit, 'src/lib/cn.ts', 'src/index.css', 'tailwind.config.js', 'index.html'];

    expect(kit.length).toBeGreaterThanOrEqual(20);

    for (const path of shared) {
      expect(react.get(path), `react ${path}`).toBe(node.get(path));
      expect(fastapi.get(path), `fastapi ${path}`).toBe(node.get(path));
    }

    for (const starter of [react, fastapi]) {
      expect([...starter.keys()].filter((path) => path.startsWith('src/components/ui/')).sort()).toEqual(kit.sort());
    }

    // The two starters with their own server share the screens that do not talk to a specific API.
    for (const path of ['src/brand.ts', 'src/SignIn.tsx', 'src/Account.tsx']) {
      expect(fastapi.get(path), `fastapi ${path}`).toBe(node.get(path));
    }

    expect(fastapi.get('.devr/prompt')).toContain('src/components/ui is the app');
    expect(fastapi.get('vite.config.ts')).toContain('devrLoc');
  });

  it('refuses names that are not bundled templates', async () => {
    expect(bundledTemplateName('someone/else')).toBeNull();
    expect(await bundledTemplateFiles('devr-it/template-../secrets')).toBeNull();
    expect(await bundledTemplateFiles('devr-it/template-constructor')).toBeNull();
  });
});

describe('template route with bundled starters', () => {
  it('serves a bundled starter without any network request', async () => {
    const { loader } = await import('~/routes/api.github-template');
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const response = await loader({
      request: new Request('http://localhost/api/github-template?repo=devr-it/template-react'),
      context: {},
    });

    const files = (await response.json()) as Array<{ path: string }>;

    expect(response.status).toBe(200);
    expect(files.some((file) => file.path === 'src/App.tsx')).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
