import { describe, expect, it } from 'vitest';
import { PromptLibrary as library } from '~/lib/common/prompts/prompt-library';

type PromptOptions = Parameters<typeof library.getPromptFromLibrary>[1];

const BASE: PromptOptions = { cwd: '/home/project', allowedHtmlElements: [], modificationTagName: 'modifications' };

/** The system prompt for `id`, with project tools on unless `extra` says otherwise. */
function systemPrompt(id: string, extra: Partial<PromptOptions> = {}) {
  return library.getPromptFromLibrary(id, { ...BASE, projectTools: true, ...extra });
}

const TOOL_GUIDANCE = [
  '<project_mcp_workflow>',
  'read the file with workspace_read_file and numbered: true',
  'then call workspace_replace_lines with startLine and endLine',
  'call workspace_patch_file with a short oldText that appears exactly once',
  'Do independent work in one step',
  'A one-screen tool stays one screen',
];

// Leftovers from the tag-based format, plus marketing filler, must not reach tool-using builds.
const TAG_FORMAT = ['<devrArtifact id=', '<devrAction type=', 'bespoke masterpieces'];

describe('prompt for builds with project tools', () => {
  const ids = library.getList().map((entry) => entry.id);

  it.each(ids)('%s explains the tools and drops the tag format', (id) => {
    const text = systemPrompt(id);

    TOOL_GUIDANCE.forEach((phrase) => expect(text).toContain(phrase));
    TAG_FORMAT.forEach((phrase) => expect(text).not.toContain(phrase));
  });

  it('still teaches the tag format when tools are off', () => {
    expect(systemPrompt('default', { projectTools: false })).toContain('<devrArtifact');
  });

  it('keeps per-request values after the shared, cacheable part', () => {
    const scheme = { palette: { primary: '#000000' }, features: [], font: ['Inter'] } as never;
    const without = systemPrompt('default');
    const shared = without.slice(0, without.indexOf('<this_project>'));

    expect(shared.length).toBeGreaterThan(1000);
    expect(systemPrompt('default', { designScheme: scheme }).startsWith(shared)).toBe(true);
  });

  it('names the runtime the project actually runs in', () => {
    const inBrowser = systemPrompt('default');
    const inSandbox = systemPrompt('default', { runtime: 'sandbox' });

    expect(inBrowser).toEqual(expect.stringContaining('Node.js runtime inside the browser'));
    expect(inBrowser).toEqual(expect.stringContaining('Python code do not'));
    expect(inSandbox).toEqual(expect.stringContaining('its own Linux container'));
    expect(inSandbox).toEqual(expect.stringContaining('Its API runs in the preview'));
    expect(inSandbox).not.toContain('inside the browser');

    const everyRuntime = [inBrowser, inSandbox, systemPrompt('default', { projectTools: false })];
    expect(everyRuntime.some((text) => /projectRuntime/i.test(text))).toBe(false);
  });
});
