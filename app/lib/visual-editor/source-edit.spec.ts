import { describe, expect, it } from 'vitest';
import { childrenText, elementAtLoc, encodeJsxText, offsetAt, parseLoc, readElement } from './jsx-source';
import { changedLine, planEdit, resolveFile, type EditPlan } from './source-edit';

const APP = `import { Sparkles } from 'lucide-react';
import { Button } from './Button';

export default function App({ items }: { items: string[] }) {
  const count = items.length;
  return (
    <main className="flex min-h-screen p-6 text-neutral-900 dark:bg-neutral-950">
      <h1 className="mt-4 text-2xl font-semibold">Your app starts here</h1>
      <p className="text-sm">
        Don't worry, it's {count > 1 ? 'many' : 'one'} &amp; more
      </p>
      <p className="text-sm text-gray-500">
        Devr is building it now.
      </p>
      {items.map((item) => (
        <li key={item} className={\`px-2 \${item ? 'bg-white' : 'bg-gray-100'}\`}>
          {item}
        </li>
      ))}
      <Sparkles className="h-8 w-8 text-neutral-400" />
      <Button variant="primary">Save</Button>
      <img src="/logo.png" alt="Logo" />
      <img src={logo} alt="" />
      <span>{' '}</span>
      <div className={cn('rounded-lg p-4', active && 'ring-2')}>Box</div>
      <div className={active ? 'bg-blue-500' : 'bg-gray-100'}>Toggle</div>
      <section>
        <h2>Title</h2>
      </section>
    </main>
  );
}
`;

const PATH = '/home/project/src/App.tsx';
const BUTTON = 'export const Button = (props) => <button className="px-4 py-2" {...props} />;\n';
const files = { [PATH]: APP, '/home/project/src/Button.tsx': BUTTON };

/** The loc the dev build would stamp on the first element whose opening tag starts with `start`. */
function locOf(start: string, nth = 0, content = APP, file = 'src/App.tsx') {
  let index = -1;

  for (let count = 0; count <= nth; count++) {
    index = content.indexOf(start, index + 1);
  }

  if (index < 0) {
    throw new Error(`not found: ${start}`);
  }

  const before = content.slice(0, index);
  const line = before.split('\n').length;
  const col = index - before.lastIndexOf('\n');

  return `${file}:${line}:${col}`;
}

function after(plan: EditPlan) {
  if (!plan.ok) {
    throw new Error(plan.reason);
  }

  return plan.after;
}

describe('jsx source reading', () => {
  it('parses stamps, including file names with colons', () => {
    expect(parseLoc('src/App.tsx:12:5')).toEqual({ file: 'src/App.tsx', line: 12, col: 5 });
    expect(parseLoc('C:/app/src/App.tsx:3:1')).toEqual({ file: 'C:/app/src/App.tsx', line: 3, col: 1 });
    expect(parseLoc('nope')).toBeNull();
    expect(parseLoc('src/App.tsx:0:1')).toBeNull();
    expect(offsetAt('ab\ncd', 2, 2)).toBe(4);
    expect(offsetAt('ab\ncd', 5, 1)).toBe(-1);
  });

  it('reads an element with nested elements, expressions and apostrophes in text', () => {
    const main = elementAtLoc(APP, parseLoc(locOf('<main'))!, 'main')!;
    expect(main).not.toBeNull();
    expect(APP.slice(main.end - 7, main.end)).toBe('</main>');

    const li = elementAtLoc(APP, parseLoc(locOf('<li'))!, 'li')!;
    expect(APP.slice(li.start, li.end)).toMatch(/^<li [\s\S]*<\/li>$/);
    expect(li.attributes.map((attribute) => attribute.name)).toEqual(['key', 'className']);
  });

  it('refuses a stale stamp whose tag does not match', () => {
    expect(elementAtLoc(APP, parseLoc(locOf('<h1'))!, 'p')).toBeNull();
    expect(elementAtLoc(APP, { file: 'x', line: 8, col: 2 }, 'h1')).toBeNull();
  });

  it('classifies children as text, expression, elements or empty', () => {
    const kind = (start: string, nth = 0) => childrenText(APP, readElement(APP, APP.indexOf(start, nth))!).kind;

    expect(kind('<h1')).toBe('text');
    expect(kind('<p className="text-sm">')).toBe('expression');
    expect(kind('<section')).toBe('elements');
    expect(kind('<img')).toBe('empty');
    expect(childrenText(APP, readElement(APP, APP.indexOf('<span>'))!)).toMatchObject({ kind: 'text', text: ' ' });
  });

  it('writes text as plain JSX when safe, else as a string literal', () => {
    expect(encodeJsxText('Hello there')).toBe('Hello there');
    expect(encodeJsxText("It's 5 > 3")).toBe(`{"It's 5 > 3"}`);
    expect(encodeJsxText('Use {braces}')).toBe('{"Use {braces}"}');
    expect(encodeJsxText('Tom &amp; Jerry')).toBe('{"Tom &amp; Jerry"}');
  });
});

describe('text edits', () => {
  it('replaces text in place and keeps the rest of the file byte for byte', () => {
    const result = after(
      planEdit(
        files,
        { loc: locOf('<h1'), tagName: 'H1' },
        { kind: 'text', previous: 'Your app starts here', next: 'Welcome back' },
      ),
    );

    expect(result).toBe(APP.replace('>Your app starts here<', '>Welcome back<'));
  });

  it('keeps the indentation of multi-line text', () => {
    const result = after(
      planEdit(
        files,
        { loc: locOf('<p className="text-sm text-gray-500"'), tagName: 'p' },
        { kind: 'text', previous: 'Devr is building it now.', next: 'Almost ready.' },
      ),
    );

    expect(result).toContain('<p className="text-sm text-gray-500">\n        Almost ready.\n      </p>');
  });

  it('edits the text where a component is used', () => {
    const result = after(
      planEdit(
        files,
        { loc: locOf('<button', 0, BUTTON, 'src/Button.tsx'), use: locOf('<Button'), tagName: 'button' },
        { kind: 'text', previous: 'Save', next: 'Save changes' },
      ),
    );

    expect(result).toContain('<Button variant="primary">Save changes</Button>');
  });

  it('falls back to the AI with the exact location for text from data', () => {
    const data = planEdit(
      files,
      { loc: locOf('<li'), tagName: 'li' },
      { kind: 'text', previous: 'apples', next: 'pears' },
    );
    expect(data).toEqual({
      ok: false,
      reason: expect.stringMatching(/data/),
      where: `src/App.tsx, line ${locOf('<li').split(':')[1]}`,
    });

    const mixed = planEdit(
      files,
      { loc: locOf('<section'), tagName: 'section' },
      { kind: 'text', previous: 'Title', next: 'x' },
    );
    expect(mixed.ok).toBe(false);

    const differs = planEdit(
      files,
      { loc: locOf('<h1'), tagName: 'h1' },
      { kind: 'text', previous: 'Translated', next: 'x' },
    );
    expect(differs).toMatchObject({ ok: false, reason: expect.stringMatching(/not written here/) });

    expect(planEdit(files, { tagName: 'h1' }, { kind: 'text', previous: 'a', next: 'b' }).ok).toBe(false);
  });
});

describe('class edits', () => {
  const h1 = { loc: locOf('<h1'), tagName: 'h1' };

  it('swaps a token within its group and touches nothing else', () => {
    const result = after(planEdit(files, h1, { kind: 'class', group: 'font-size', token: 'text-4xl' }));
    expect(result).toBe(APP.replace('mt-4 text-2xl font-semibold', 'mt-4 text-4xl font-semibold'));
  });

  it('swaps colour tokens without mixing them up with sizes', () => {
    const p = { loc: locOf('<p className="text-sm text-gray-500"'), tagName: 'p' };
    const result = after(planEdit(files, p, { kind: 'class', group: 'text-color', token: 'text-slate-900' }));
    expect(result).toContain('<p className="text-sm text-slate-900">');
  });

  it('keeps variant tokens and adds a missing group', () => {
    const main = { loc: locOf('<main'), tagName: 'main' };
    const result = after(planEdit(files, main, { kind: 'class', group: 'bg-color', token: 'bg-white' }));
    expect(result).toContain('className="flex min-h-screen p-6 text-neutral-900 dark:bg-neutral-950 bg-white"');
  });

  it('adds a className when there is none', () => {
    const h2 = { loc: locOf('<h2'), tagName: 'h2' };
    expect(after(planEdit(files, h2, { kind: 'class', group: 'text-align', token: 'text-center' }))).toContain(
      '<h2 className="text-center">Title</h2>',
    );
  });

  it('hides and shows', () => {
    const hidden = after(planEdit(files, h1, { kind: 'class', group: 'hidden', token: 'hidden' }));
    expect(hidden).toContain('className="mt-4 text-2xl font-semibold hidden"');

    const shown = after(planEdit({ [PATH]: hidden }, h1, { kind: 'class', group: 'hidden', token: null }));
    expect(shown).toBe(APP);
  });

  it('edits the string parts of cn() and template classes', () => {
    const box = { loc: locOf('<div className={cn('), tagName: 'div' };
    expect(after(planEdit(files, box, { kind: 'class', group: 'padding', token: 'p-8' }))).toContain(
      "cn('rounded-lg p-8', active && 'ring-2')",
    );
    expect(after(planEdit(files, box, { kind: 'class', group: 'text-color', token: 'text-red-600' }))).toContain(
      "cn('rounded-lg p-4 text-red-600', active && 'ring-2')",
    );

    const li = { loc: locOf('<li'), tagName: 'li' };
    expect(after(planEdit(files, li, { kind: 'class', group: 'padding-x', token: 'px-4' }))).toContain(
      "className={`px-4 ${item ? 'bg-white' : 'bg-gray-100'}`}",
    );
  });

  it('asks the AI when the class depends on state', () => {
    const toggle = { loc: locOf('<div className={active'), tagName: 'div' };
    expect(planEdit(files, toggle, { kind: 'class', group: 'bg-color', token: 'bg-red-500' })).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/state/),
    });
  });

  it('styles a component instance where it is used', () => {
    const icon = { use: locOf('<Sparkles'), tagName: 'svg' };
    expect(after(planEdit(files, icon, { kind: 'class', group: 'text-color', token: 'text-blue-500' }))).toContain(
      '<Sparkles className="h-8 w-8 text-blue-500" />',
    );
  });

  it('swaps a token where it is written, even inside a component', () => {
    const button = { loc: locOf('<button', 0, BUTTON, 'src/Button.tsx'), use: locOf('<Button'), tagName: 'button' };
    const plan = planEdit(files, button, { kind: 'class', group: 'padding-x', token: 'px-6' });
    expect(plan.ok && plan.path).toBe('/home/project/src/Button.tsx');
    expect(after(plan)).toContain('className="px-6 py-2"');
  });

  it('reports a stale preview instead of editing the wrong element', () => {
    const moved = { loc: 'src/App.tsx:3:1', tagName: 'h1' };
    expect(planEdit(files, moved, { kind: 'class', group: 'padding', token: 'p-4' })).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/catching up/),
    });
  });
});

describe('image edits', () => {
  it('replaces a literal src', () => {
    const img = { loc: locOf('<img src="/logo.png"'), tagName: 'img' };
    expect(after(planEdit(files, img, { kind: 'attr', name: 'src', value: '/team-photo.jpg' }))).toContain(
      '<img src="/team-photo.jpg" alt="Logo" />',
    );
  });

  it('asks the AI for an imported image and refuses unsafe values', () => {
    const imported = { loc: locOf('<img src={logo}'), tagName: 'img' };
    expect(planEdit(files, imported, { kind: 'attr', name: 'src', value: '/a.png' })).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/image comes from code/),
    });

    const img = { loc: locOf('<img src="/logo.png"'), tagName: 'img' };
    expect(planEdit(files, img, { kind: 'attr', name: 'src', value: '"><script>' }).ok).toBe(false);
  });
});

describe('helpers', () => {
  it('resolves stamped paths to project files', () => {
    expect(resolveFile(files, 'src/App.tsx')).toBe(PATH);
    expect(resolveFile(files, './src/App.tsx')).toBe(PATH);
    expect(resolveFile(files, 'src/Missing.tsx')).toBeNull();
  });

  it('finds the changed line', () => {
    expect(changedLine('a\nb\nc', 'a\nB\nc')).toBe(2);
  });
});
