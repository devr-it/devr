import * as fc from 'fast-check';
import * as vt from 'vitest';
import * as pc from './projectCommands';
import { getMessageText as textOf } from '~/lib/persistence/messageMigration';

const { describe, it, expect } = vt;

const NOTHING_TO_RUN = { type: '', followupMessage: '' };

/** Detects commands for a project made of just these files. */
const detect = (files: Record<string, string>) =>
  pc.detectProjectCommands(Object.entries(files).map(([path, content]) => ({ path, content })));

describe('escaping our own tags inside user content', () => {
  it.each([
    [
      pc.escapeDevrTags,
      '<devrAction type="file" filePath="a">x</devrAction>',
      '&lt;devrAction type="file" filePath="a"&gt;x&lt;/devrAction&gt;',
    ],
    [
      pc.escapeDevrArtifactTags,
      '<devrArtifact id="a">x</devrArtifact>',
      '&lt;devrArtifact id="a"&gt;x&lt;/devrArtifact&gt;',
    ],
    [pc.escapeDevrAActionTags, 'end </devrAction> here', 'end &lt;/devrAction&gt; here'],
    [pc.escapeDevrTags, '<devrArtifact id="x">', '&lt;devrArtifact id="x"&gt;'],
  ])('%#: turns tags, paired or lone, into text', (escape, raw, escaped) => {
    expect(escape(raw)).toBe(escaped);
  });

  it('does not touch look-alike or unrelated markup', () => {
    const untouched = '<div class="a"><devrActions/><span>&lt;</span></div>';
    expect(pc.escapeDevrTags(untouched)).toBe(untouched);
  });

  it('leaves no live tag in any mix of fragments', () => {
    const fragments = ['<devrAction>', '</devrAction>', '<devrArtifact id="a">', '</devrArtifact>', 'x', '<', '>'];

    fc.assert(
      fc.property(fc.array(fc.constantFrom(...fragments)), (parts) => {
        expect(pc.escapeDevrTags(parts.join(''))).not.toMatch(/<\/?devr(Action|Artifact)\b/);
      }),
    );
  });
});

describe('turning detected commands into actions', () => {
  it('produces nothing for a project with nothing to run', () => {
    expect(pc.createCommandActionsString(NOTHING_TO_RUN)).toBe('');
    expect(pc.createCommandsMessage(NOTHING_TO_RUN)).toBeNull();
  });

  it('puts the install step before the start step, after the follow-up text', () => {
    const reply = pc.createCommandsMessage({
      type: 'Node.js',
      followupMessage: 'Starting it up.',
      setupCommand: 'npm install',
      startCommand: 'npm run dev',
    })!;

    const body = textOf(reply);
    const install = body.indexOf('<devrAction type="shell">npm install</devrAction>');
    const start = body.indexOf('<devrAction type="start">npm run dev</devrAction>');

    expect(reply.role).toBe('assistant');
    expect(body).toMatch(/^Starting it up\.\n\n<devrArtifact id="project-setup" title="Project Setup">/);
    expect(install).toBeGreaterThan(-1);
    expect(install).toBeLessThan(start);
  });

  it('serves a static site without an install step', async () => {
    const actions = pc.createCommandActionsString(await detect({ 'index.html': '' }));
    expect(actions).toBe('\n<devrAction type="start">npx --yes serve</devrAction>\n');
  });
});

describe('command detection on unusual projects', () => {
  it.each([
    ['an unparsable manifest', { 'package.json': '{' }],
    ['notes only', { 'notes.md': '# hi' }],
  ])('finds nothing to run in %s', async (_label, files) => {
    expect(await detect(files)).toEqual(NOTHING_TO_RUN);
  });

  it('uses the lockfile when packageManager names a tool it does not know', async () => {
    const found = await detect({
      'package.json': JSON.stringify({ packageManager: 'deno@2', scripts: { preview: 'vite preview' } }),
      'bun.lockb': '',
    });

    expect([found.setupCommand, found.startCommand]).toEqual(['bun install', 'bun run preview']);
  });

  it('picks the dev script ahead of start and preview', async () => {
    const found = await detect({ 'package.json': JSON.stringify({ scripts: { preview: 'p', start: 's', dev: 'd' } }) });
    expect(found.startCommand).toBe('npm run dev');
  });

  it('installs but does not start when the manifest is not an object', async () => {
    const found = await detect({ 'package.json': '"just a string"' });

    expect(found.type).toBe('Node.js');
    expect(found.setupCommand).toBe('npm install --no-audit --no-fund');
    expect(found).not.toHaveProperty('startCommand', vt.expect.anything());
  });
});
