import * as fc from 'fast-check';
import { it, expect, describe } from 'vitest';
import { PromptLibrary as Library } from './prompt-library';

const promptOpts = { cwd: '/home/project', allowedHtmlElements: [] as string[], modificationTagName: 'edits' };

const resolve = (id: string) => Library.getPromptFromLibrary(id, promptOpts);

describe('PromptLibrary prompt resolution', () => {
  it('maps every id that is not registered onto the default template', () => {
    const known = new Set(Library.getList().map((entry) => entry.id));
    const baseline = resolve('default');

    fc.assert(
      fc.property(
        fc.string().filter((id) => !known.has(id)),
        (id) => {
          expect(resolve(id)).toBe(baseline);
        },
      ),
      { examples: [['simple-sal'], ['hasOwnProperty'], ['valueOf'], ['__proto__']] },
    );
  });

  it('renders the registered default template with the artifact markup', () => {
    expect(resolve('default')).toContain('<devrArtifact');
  });

  it('treats a renamed legacy prompt id as a stale preference instead of failing', () => {
    expect(() => resolve('diligent-dan')).not.toThrow();
    expect(resolve('diligent-dan')).toBe(resolve('default'));
  });

  it('lists the default template with a label', () => {
    expect(Library.getList()).toContainEqual(expect.objectContaining({ id: 'default', label: expect.any(String) }));
  });
});
