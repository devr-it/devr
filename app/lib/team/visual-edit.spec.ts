import { describe, expect, it } from 'vitest';
import { fallbackLoc, isSourceFile, type LocateInput } from './visual-edit';
import { planEdit } from '~/lib/visual-editor/source-edit';

const app = `export function App() {
  return (
    <main className="p-4">
      <h1 className="text-3xl font-bold">Counter</h1>
      <button onClick={() => setCount(count + 1)} className="btn">Add one</button>
      <a onClick={() => go()} className="link">Docs</a>
      <p>{count > 1 ? 'many' : 'one'}</p>
      <li>Same</li>
      <li>Same</li>
    </main>
  );
}
`;

const base: LocateInput = {
  files: { '/home/project/src/App.tsx': app },
  tagName: 'H1',
  classAttr: 'text-3xl font-bold',
  originalText: 'Counter',
  hasChildElements: false,
};

describe('fallbackLoc (projects without source stamps)', () => {
  it('finds an element by its exact class attribute', () => {
    expect(fallbackLoc(base)).toEqual({ loc: '/home/project/src/App.tsx:4:7' });
  });

  it('finds an element by tag and text when it has no unique class', () => {
    expect(fallbackLoc({ ...base, tagName: 'BUTTON', classAttr: '', originalText: 'Add one' })).toEqual({
      loc: '/home/project/src/App.tsx:5:7',
    });
    expect(fallbackLoc({ ...base, tagName: 'A', classAttr: 'link', originalText: 'Docs' })).toEqual({
      loc: '/home/project/src/App.tsx:6:7',
    });
  });

  it('gives a reason when the element is missing or repeated', () => {
    expect('reason' in fallbackLoc({ ...base, classAttr: 'nope', originalText: 'Missing' })).toBe(true);
    expect(fallbackLoc({ ...base, tagName: 'LI', classAttr: '', originalText: 'Same' })).toEqual({
      reason: 'This element appears in several places in the code.',
    });
  });

  it('feeds the same source edits as a stamped element', () => {
    const found = fallbackLoc(base);

    if (!('loc' in found)) {
      throw new Error(found.reason);
    }

    const plan = planEdit(
      base.files,
      { loc: found.loc, tagName: 'h1' },
      { kind: 'text', previous: 'Counter', next: 'Clicks' },
    );
    expect(plan.ok && plan.after).toContain('<h1 className="text-3xl font-bold">Clicks</h1>');
  });

  it('skips dependencies and build output', () => {
    expect(isSourceFile('/home/project/src/App.tsx')).toBe(true);
    expect(isSourceFile('/home/project/node_modules/x/App.tsx')).toBe(false);
    expect(isSourceFile('/home/project/dist/App.jsx')).toBe(false);
  });
});
