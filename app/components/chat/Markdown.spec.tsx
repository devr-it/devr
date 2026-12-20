import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Markdown } from './Markdown';

const openFile = vi.fn();

vi.mock('./Artifact', () => ({
  Artifact: ({ messageId, artifactId }: { messageId: string; artifactId: string }) => (
    <div data-testid="artifact">
      {messageId}:{artifactId}
    </div>
  ),
  openArtifactInWorkbench: (path: string) => openFile(path),
}));

vi.mock('./CodeBlock', () => ({
  CodeBlock: ({ code, language, isStreaming }: { code: string; language: string; isStreaming?: boolean }) => (
    <pre data-testid="code" data-language={language} data-streaming={String(Boolean(isStreaming))}>
      {code}
    </pre>
  ),
}));

afterEach(() => {
  vi.restoreAllMocks();
  openFile.mockReset();
});

const quickActions = (...buttons: string[]) =>
  `<div class="__devrQuickAction__" data-devr-quick-action="true">${buttons.join('')}</div>`;
const button = (type: string, extra: string, label: string) =>
  `<button class="__devrQuickAction__" data-devr-quick-action="true" data-type="${type}" ${extra}>${label}</button>`;

describe('Markdown', () => {
  it('renders GitHub-flavoured markdown', () => {
    const { container } = render(<Markdown>{'# Title\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n~~gone~~'}</Markdown>);

    expect(screen.getByRole('heading', { name: 'Title' })).toBeInTheDocument();
    expect(container.querySelector('table')).not.toBeNull();
    expect(container.querySelector('del')?.textContent).toBe('gone');
  });

  it('hands fenced code to the code block with its language', () => {
    render(<Markdown isStreaming>{'```tsx\nconst a = 1;\n```'}</Markdown>);

    const code = screen.getByTestId('code');
    expect(code).toHaveAttribute('data-language', 'tsx');
    expect(code).toHaveAttribute('data-streaming', 'true');
    expect(code.textContent).toBe('const a = 1;\n');
  });

  it('survives an empty fence', () => {
    const { container } = render(<Markdown>{'```\n```'}</Markdown>);
    expect(container.querySelector('pre')).not.toBeNull();
  });

  it('strips unsafe HTML', () => {
    const { container } = render(
      <Markdown html>{'<script>window.hacked = 1</script><img src=x onerror="alert(1)"><b>bold</b>'}</Markdown>,
    );

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('b')?.textContent).toBe('bold');
  });

  it('opens outside links in a new tab without an opener', () => {
    render(<Markdown>{'[site](https://example.com) and [top](#top)'}</Markdown>);

    const site = screen.getByRole('link', { name: 'site' });
    expect(site).toHaveAttribute('target', '_blank');
    expect(site).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByRole('link', { name: 'top' })).not.toHaveAttribute('target');
  });

  it('drops script links', () => {
    render(<Markdown>{'[bad](javascript:alert(1))'}</Markdown>);
    expect(screen.getByText('bad').closest('a')?.getAttribute('href') ?? '').not.toMatch(/javascript/i);
  });

  it('renders artifacts, thoughts and selected elements', () => {
    const element = encodeURIComponent(JSON.stringify({ tagName: 'BUTTON', className: 'cta', displayText: 'Buy now' }));
    render(
      <Markdown html>
        {[
          '<div class="__devrArtifact__" data-message-id="m1" data-artifact-id="a1"></div>',
          '<think>pondering</think>',
          `<div class="__devrSelectedElement__" data-element="${element}"></div>`,
        ].join('\n\n')}
      </Markdown>,
    );

    expect(screen.getByTestId('artifact').textContent).toBe('m1:a1');
    expect(screen.getByText('Thought process')).toBeInTheDocument();
    expect(screen.getByText('BUTTON')).toBeInTheDocument();
    expect(screen.getByText('.cta')).toBeInTheDocument();
    expect(screen.getByText('Buy now')).toBeInTheDocument();
  });

  it('leaves out buttons that would send a message when there is no way to send one', () => {
    render(
      <Markdown html>
        {quickActions(
          button('message', 'data-message="Add tests"', 'Add tests'),
          button('implement', 'data-message="Build it"', 'Build it'),
          button('link', 'data-href="https://example.com"', 'Read more'),
        )}
      </Markdown>,
    );

    expect(screen.queryByText('Add tests')).toBeNull();
    expect(screen.queryByText('Build it')).toBeNull();
    expect(screen.getByText('Read more')).toBeTruthy();
  });

  it('sends a quick-action message tagged with the model and provider', () => {
    const append = vi.fn();
    render(
      <Markdown html append={append} model="m-1" provider={{ name: 'Prov' } as never}>
        {quickActions(button('message', 'data-message="Add tests"', 'Add tests'))}
      </Markdown>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add tests' }));

    expect(append).toHaveBeenCalledTimes(1);
    expect(append.mock.calls[0][0].parts[0].text).toBe('[Model: m-1]\n\n[Provider: Prov]\n\nAdd tests');
  });

  it('offers to build a plan in discuss mode and switches to build', () => {
    const append = vi.fn();
    const setChatMode = vi.fn();
    render(
      <Markdown html chatMode="discuss" append={append} setChatMode={setChatMode}>
        {quickActions(button('implement', 'data-message="Build it"', 'Build it'))}
      </Markdown>,
    );

    expect(screen.getByText('Ready to build this?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Build it' }));

    expect(setChatMode).toHaveBeenCalledWith('build');
    expect(append).toHaveBeenCalledTimes(1);
  });

  it('hides the build card while streaming', () => {
    render(
      <Markdown html chatMode="discuss" isStreaming>
        {quickActions(button('implement', 'data-message="Build it"', 'Build it'))}
      </Markdown>,
    );

    expect(screen.queryByText('Ready to build this?')).toBeNull();
  });

  it('opens files and safe links, refusing script links', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(
      <Markdown html>
        {quickActions(
          button('file', 'data-path="src/App.tsx"', 'Open file'),
          button('link', 'data-href="https://example.com/docs"', 'Docs'),
          button('link', 'data-href="javascript:alert(1)"', 'Evil'),
        )}
      </Markdown>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open file' }));
    expect(openFile).toHaveBeenCalledWith('src/App.tsx');

    fireEvent.click(screen.getByRole('button', { name: 'Docs' }));
    expect(open).toHaveBeenCalledWith('https://example.com/docs', '_blank', 'noopener,noreferrer');

    fireEvent.click(screen.getByRole('button', { name: 'Evil' }));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('renders the same text whether or not the message is streaming', () => {
    const text = '# Plan\n\nStep one\n\n```js\nlet x;\n\nx = 1;\n```\n\nDone';
    const visible = (container: HTMLElement) => (container.textContent ?? '').replace(/\s+/g, '');
    const streamed = render(<Markdown isStreaming>{text}</Markdown>).container;
    const settled = render(<Markdown>{text}</Markdown>).container;

    expect(visible(streamed)).toBe(visible(settled));
    expect(streamed.querySelectorAll('h1, p, pre').length).toBe(settled.querySelectorAll('h1, p, pre').length);
  });

  it('shows limited markdown as source text', () => {
    const { container } = render(<Markdown limitedMarkdown>{'# Heading\n\n**bold**'}</Markdown>);

    expect(container.querySelector('h1')).toBeNull();
    expect(container.textContent).toContain('# Heading');
    expect(container.querySelector('strong')?.textContent).toBe('bold');
  });
});
