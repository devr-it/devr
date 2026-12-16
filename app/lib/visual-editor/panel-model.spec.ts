import { describe, expect, it } from 'vitest';
import { EditHistory } from './history';
import {
  askAiPrompt,
  changeLabel,
  panelSections,
  panelValues,
  publicFileName,
  textLabel,
  usesTailwind,
  type VisualSelection,
} from './panel-model';

const heading: VisualSelection = {
  tagName: 'H1',
  loc: 'src/App.tsx:8:7',
  use: null,
  classAttr: 'mt-4 text-2xl font-semibold text-neutral-900',
  text: 'Your app starts here',
  textOnly: true,
  isImage: false,
  count: 1,
};

describe('panel sections and values', () => {
  it('shows text and typography for text, image controls for images', () => {
    expect(panelSections(heading)).toMatchObject({ text: true, typography: true, colors: true, image: false });
    expect(panelSections({ ...heading, tagName: 'IMG', isImage: true, text: '', textOnly: false })).toMatchObject({
      text: false,
      colors: false,
      image: true,
    });
    expect(panelSections({ ...heading, tagName: 'SECTION', textOnly: false })).toMatchObject({
      text: false,
      typography: false,
    });
  });

  it('reads current values from the classes', () => {
    expect(
      panelValues('px-4 py-2 p-1 rounded-lg bg-blue-600 text-white text-sm font-medium text-center hidden'),
    ).toEqual({
      padding: { all: '1', x: '4', y: '2' },
      margin: { all: null, x: null, y: null },
      textColor: 'white',
      bgColor: 'blue-600',
      size: 'sm',
      weight: 'medium',
      align: 'center',
      radius: 'lg',
      hidden: true,
    });
    expect(panelValues('p-6 rounded').padding).toEqual({ all: '6', x: '6', y: '6' });
    expect(panelValues('rounded').radius).toBe('');
  });

  it('labels changes in plain words', () => {
    expect(changeLabel('padding', '4', '6')).toBe('Padding 4 → 6');
    expect(changeLabel('bg-color', null, 'blue-500')).toBe('Background blue-500');
    expect(changeLabel('radius', 'lg', '')).toBe('Corners lg → default');
    expect(changeLabel('hidden', null, 'hidden')).toBe('Hidden');
    expect(changeLabel('text-color', 'red-500', null)).toBe('Text colour removed');
    expect(textLabel('Hello', 'A much longer heading than fits in a label')).toBe(
      'Text “Hello” → “A much longer heading than…”',
    );
  });
});

describe('asking the AI', () => {
  it('sends the request with the exact location and context', () => {
    const prompt = askAiPrompt(
      { ...heading, use: 'src/Hero.tsx:3:5', count: 3 },
      'Make this a gradient headline',
      'This text comes from data.',
    );

    expect(prompt).toBe(
      [
        'Make this a gradient headline',
        '',
        'This is about the element I selected in the preview: h1 “Your app starts here”.',
        'It is written in src/App.tsx, line 8 and used in src/Hero.tsx, line 3.',
        'Its classes: mt-4 text-2xl font-semibold text-neutral-900',
        'It appears 3 times on the page (a list or a repeated component).',
        'The visual editor could not make this change directly: This text comes from data.',
      ].join('\n'),
    );
  });

  it('works without a source stamp', () => {
    expect(askAiPrompt({ ...heading, loc: null, classAttr: '' }, 'Bigger')).toBe(
      'Bigger\n\nThis is about the element I selected in the preview: h1 “Your app starts here”.',
    );
  });
});

describe('project helpers', () => {
  it('detects Tailwind', () => {
    expect(usesTailwind({ '/home/project/tailwind.config.js': '' })).toBe(true);
    expect(usesTailwind({ '/home/project/package.json': '{"devDependencies":{"tailwindcss":"^3"}}' })).toBe(true);
    expect(usesTailwind({ '/home/project/package.json': '{"dependencies":{"react":"^18"}}' })).toBe(false);
  });

  it('names uploaded images for public/', () => {
    const taken = new Set(['team-photo.jpg']);
    expect(publicFileName('Team Photo.JPG', (name) => taken.has(name))).toBe('team-photo-2.jpg');
    expect(publicFileName('../../etc/passwd', () => false)).toBe('passwd.png');
    expect(publicFileName('ملف.png', () => false)).toBe('image.png');
  });
});

describe('undo and redo', () => {
  it('replays whole-file steps in order', () => {
    const files: Record<string, string> = { a: 'one' };
    const history = new EditHistory();
    const current = (path: string) => files[path];

    files.a = 'two';
    history.push({ path: 'a', before: 'one', after: 'two', label: 'first' });
    files.a = 'three';
    history.push({ path: 'a', before: 'two', after: 'three', label: 'second' });

    let step = history.undo(current);
    expect(step).toEqual({ ok: true, path: 'a', content: 'two', label: 'second' });
    files.a = 'two';

    step = history.redo(current);
    expect(step).toEqual({ ok: true, path: 'a', content: 'three', label: 'second' });
    files.a = 'three';
    expect(history.canRedo).toBe(false);
  });

  it('ignores no-op steps and clears redo on a new edit', () => {
    const history = new EditHistory();
    history.push({ path: 'a', before: 'x', after: 'x', label: 'none' });
    expect(history.canUndo).toBe(false);

    history.push({ path: 'a', before: 'x', after: 'y', label: 'one' });
    history.undo(() => 'y');
    expect(history.canRedo).toBe(true);
    history.push({ path: 'a', before: 'x', after: 'z', label: 'two' });
    expect(history.canRedo).toBe(false);
  });

  it('refuses to overwrite a file changed elsewhere', () => {
    const history = new EditHistory();
    history.push({ path: 'a', before: 'x', after: 'y', label: 'one' });

    expect(history.undo(() => 'changed by the AI')).toMatchObject({ ok: false });
    expect(history.canUndo).toBe(false);
  });

  it('keeps a bounded number of steps', () => {
    const history = new EditHistory(2);
    history.push({ path: 'a', before: '1', after: '2', label: '' });
    history.push({ path: 'a', before: '2', after: '3', label: '' });
    history.push({ path: 'a', before: '3', after: '4', label: '' });

    expect(history.undo(() => '4').ok).toBe(true);
    expect(history.undo(() => '3').ok).toBe(true);
    expect(history.undo(() => '2').ok).toBe(false);
  });
});
