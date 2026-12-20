import { fireEvent, render, screen } from '@testing-library/react';
import { atom } from 'nanostores';
import { describe, expect, it, vi } from 'vitest';
import { VisualEditPanel } from './VisualEditPanel';
import type { VisualSelection } from '~/lib/visual-editor/panel-model';

vi.mock('~/lib/stores/workspace/workbench', () => ({
  workbenchStore: {
    files: atom({
      '/home/project/tailwind.config.js': {
        type: 'file',
        content: "export default { theme: { extend: { colors: { brand: '#0d99ff' } } } }",
        isBinary: false,
      },
      '/home/project/src/App.tsx': {
        type: 'file',
        content: '<h1 className="text-2xl text-gray-900 p-4">Hello</h1>',
        isBinary: false,
      },
    }),
  },
}));

const heading: VisualSelection = {
  tagName: 'H1',
  loc: 'src/App.tsx:1:1',
  use: null,
  classAttr: 'text-2xl text-gray-900 p-4',
  text: 'Hello',
  textOnly: true,
  isImage: false,
  count: 1,
};

function setup(
  selection: VisualSelection | null = heading,
  fallback = null as null | { reason: string; where?: string; request: string },
) {
  const props = {
    selection,
    fallback,
    busy: false,
    canUndo: true,
    canRedo: false,
    onApply: vi.fn(async () => true),
    onCommitText: vi.fn(async () => true),
    onStartTextEdit: vi.fn(),
    onSelectParent: vi.fn(),
    onClose: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onReplaceImage: vi.fn(),
    onAskAi: vi.fn(),
    onDismissFallback: vi.fn(),
  };

  render(<VisualEditPanel {...props} />);

  return props;
}

describe('VisualEditPanel', () => {
  it('renders nothing without a selection', () => {
    setup(null);
    expect(screen.queryByLabelText('Edit element')).toBeNull();
  });

  it('shows the element, where it lives and its current values', () => {
    setup();
    expect(screen.getByText('h1 “Hello”')).toBeTruthy();
    expect(screen.getByText('src/App.tsx, line 1')).toBeTruthy();
    expect((screen.getByLabelText('Font size') as unknown as { value: string }).value).toBe('2xl');
    expect(screen.getAllByRole('radio', { name: '4' })[0].getAttribute('aria-checked')).toBe('true');
  });

  it('writes a spacing token in one click', () => {
    const props = setup();
    fireEvent.click(screen.getAllByRole('radio', { name: '8' })[0]);

    expect(props.onApply).toHaveBeenCalledWith(
      { kind: 'class', group: 'padding', token: 'p-8' },
      'Padding 4 → 8',
      'Set the padding to 8.',
    );
  });

  it('picks colours from the theme and the palette', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: /^Text/ }));
    fireEvent.click(screen.getByRole('button', { name: 'brand' }));

    expect(props.onApply).toHaveBeenCalledWith(
      { kind: 'class', group: 'text-color', token: 'text-brand' },
      'Text colour gray-900 → brand',
      'Change the text colour to brand.',
    );
  });

  it('commits text on Enter', () => {
    const props = setup();
    const field = screen.getByLabelText('Text');
    fireEvent.change(field, { target: { value: 'Hi there' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    expect(props.onCommitText).toHaveBeenCalledWith('Hello', 'Hi there');
  });

  it('offers the AI with the change already worded when the code cannot take it', () => {
    const props = setup(heading, {
      reason: 'This text comes from data or a variable, not from fixed text.',
      where: 'src/App.tsx, line 1',
      request: 'Change the text “Hello” to “Hi”.',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Ask AI to do it' }));
    expect(props.onAskAi).toHaveBeenCalledWith(
      'Change the text “Hello” to “Hi”.',
      'This text comes from data or a variable, not from fixed text. (src/App.tsx, line 1)',
    );
  });

  it('sends a free-form request to the AI', () => {
    const props = setup();
    const field = screen.getByLabelText('Ask AI to change this element');
    fireEvent.change(field, { target: { value: 'Make it a gradient' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    expect(props.onAskAi).toHaveBeenCalledWith('Make it a gradient', undefined);
  });
});
