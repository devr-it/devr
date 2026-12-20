import * as fc from 'fast-check';
import { it, expect, describe } from 'vitest';
import { getChatRequestFiles as pickFiles } from './chatRequestFiles';
import * as api from '~/lib/.server/api/schemas';
import type { FileMap as ProjectFiles } from '~/lib/common/file-tree';
import { MEMORY_PATH } from '~/lib/team/project-memory';

const ROOT = '/home/project';

function sampleProject(): ProjectFiles {
  return {
    [`${ROOT}/README.txt`]: { type: 'file', content: 'open notes', isBinary: false },
    [`${ROOT}/vault`]: { type: 'folder', isLocked: true },
    [`${ROOT}/vault/keys.txt`]: {
      type: 'file',
      content: 'sealed text',
      isBinary: false,
      isLocked: true,
      lockedByFolder: `${ROOT}/vault`,
    },
  };
}

describe('getChatRequestFiles', () => {
  it('hands the classic request the very same file map', () => {
    const project = sampleProject();

    expect(pickFiles(project, false)).toBe(project);
  });

  it('sends only locked entries to the native agent, blanking file bodies, and passes the request schema', () => {
    const project = sampleProject();
    const sent = pickFiles(project, true);

    const parsed = api.chatRequestSchema.parse({
      chatMode: 'build',
      agentMode: true,
      messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'what is in here?' }] }],
      files: sent,
    });

    expect(Object.keys(parsed.files ?? {}).sort()).toEqual([`${ROOT}/vault`, `${ROOT}/vault/keys.txt`]);
    expect(parsed.files?.[`${ROOT}/vault`]).toEqual(project[`${ROOT}/vault`]);
    expect(parsed.files?.[`${ROOT}/vault/keys.txt`]).toEqual({ ...project[`${ROOT}/vault/keys.txt`], content: '' });

    // the caller's map is not mutated
    expect(project[`${ROOT}/vault/keys.txt`]).toMatchObject({ content: 'sealed text' });
  });

  it('keeps the project memory file with its content on the native agent path', () => {
    const memoryEntry = { type: 'file' as const, content: '# Notes\n- [x] first step', isBinary: false };
    const sent = pickFiles({ ...sampleProject(), [MEMORY_PATH]: memoryEntry }, true);

    expect(sent[MEMORY_PATH]).toEqual(memoryEntry);
    expect(sent[`${ROOT}/vault/keys.txt`]).toMatchObject({ content: '' });
    expect(sent[`${ROOT}/README.txt`]).toBeUndefined();
  });

  it('never leaks the content of an unlocked or locked non-memory file to the native agent', () => {
    const entryArb = fc.record({ locked: fc.boolean(), body: fc.string({ minLength: 1 }) });

    fc.assert(
      fc.property(fc.dictionary(fc.stringMatching(/^[a-z]{1,8}$/), entryArb), (spec) => {
        const project: ProjectFiles = {};

        for (const [name, { locked, body }] of Object.entries(spec)) {
          project[`${ROOT}/src/${name}.ts`] = { type: 'file', content: body, isBinary: false, isLocked: locked };
        }

        const sent = pickFiles(project, true);

        for (const [name, { locked }] of Object.entries(spec)) {
          const out = sent[`${ROOT}/src/${name}.ts`];

          if (locked) {
            expect(out).toMatchObject({ type: 'file', content: '' });
          } else {
            expect(out).toBeUndefined();
          }
        }
      }),
    );
  });
});
