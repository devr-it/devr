import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { describe, expect, it } from 'vitest';
import { allowedHTMLElements, rehypePlugins, remarkPlugins, stripCodeFenceFromArtifact } from './markdown';

function render(source: string, options: { html?: boolean; limited?: boolean } = {}) {
  return renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      { remarkPlugins: remarkPlugins(options.limited ?? false), rehypePlugins: rehypePlugins(options.html ?? true) },
      source,
    ),
  );
}

const ARTIFACT = "<div class='__devrArtifact__'></div>";

describe('stripCodeFenceFromArtifact', () => {
  it('blanks the fence lines around an artifact, with or without a language', () => {
    expect(stripCodeFenceFromArtifact(`\`\`\`xml\n${ARTIFACT}\n\`\`\``)).toBe(`\n${ARTIFACT}\n`);
    expect(stripCodeFenceFromArtifact(`\`\`\`\n${ARTIFACT}\n\`\`\``)).toBe(`\n${ARTIFACT}\n`);
  });

  it('leaves text without an artifact, or an unfenced artifact, alone', () => {
    expect(stripCodeFenceFromArtifact('```\ncode\n```')).toBe('```\ncode\n```');
    expect(stripCodeFenceFromArtifact(ARTIFACT)).toBe(ARTIFACT);
    expect(stripCodeFenceFromArtifact('')).toBe('');
  });

  it('touches only the fence lines next to the artifact', () => {
    const input = ['intro', '```ts', ARTIFACT, '```', '```', 'other', '```'].join('\n');
    expect(stripCodeFenceFromArtifact(input)).toBe(['intro', '', ARTIFACT, '', '```', 'other', '```'].join('\n'));
  });
});

describe('allowedHTMLElements', () => {
  it('lists no element that can run script or load a document', () => {
    for (const tag of ['script', 'style', 'iframe', 'object', 'embed', 'img', 'svg', 'form', 'input', 'link']) {
      expect(allowedHTMLElements).not.toContain(tag);
    }
  });
});

describe('sanitising raw HTML', () => {
  it('drops script elements together with their content', () => {
    const html = render('Hello <script>alert("x")</script> there');

    expect(html).not.toContain('<script');
    expect(html).not.toContain('alert');
  });

  it('drops style elements with their content', () => {
    expect(render('<style>body{display:none}</style>ok')).not.toContain('display:none');
  });

  it('removes event handler attributes', () => {
    const html = render('<div onclick="steal()" onmouseover="steal()">x</div>\n\n<img src=x onerror="steal()">');

    expect(html).not.toContain('onclick');
    expect(html).not.toContain('onmouseover');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('steal');
  });

  it('removes javascript: links but keeps ordinary ones', () => {
    const html = render(
      '<a href="javascript:alert(1)">bad</a> [md](javascript:alert(2)) <a href="https://devr.it">good</a>',
    );

    expect(html).not.toContain('javascript:');
    expect(html).toContain('href="https://devr.it"');
  });

  it('unwraps elements outside the allowlist but keeps their text', () => {
    const html = render('<iframe src="https://evil.example"></iframe><section><em>kept</em></section>');

    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('<section');
    expect(html).toContain('<em>kept</em>');
  });

  it('keeps Studio classes and data attributes on divs and buttons, and no other classes', () => {
    const html = render(
      '<div class="__devrArtifact__ evil" data-message-id="m1" style="position:fixed">a</div>\n\n<button class="__devrQuickAction" data-href="/x" type="button">go</button>',
    );

    expect(html).toContain('class="__devrArtifact__"');
    expect(html).toContain('data-message-id="m1"');
    expect(html).toContain('class="__devrQuickAction"');
    expect(html).toContain('type="button"');
    expect(html).not.toContain('evil');
    expect(html).not.toContain('position:fixed');
  });

  it('shows raw HTML as text when HTML is off', () => {
    const html = render('<b>bold</b>', { html: false });
    expect(html).not.toContain('<b>');
  });
});

describe('markdown features', () => {
  it('turns think blocks into a thought panel', () => {
    const html = render('<think>\nplanning\n</think>\n\nAnswer');

    expect(html).toContain('<div class="__devrThought__">');
    expect(html).toContain('planning');
    expect(html).toContain('Answer');
  });

  it('renders GitHub tables and strikethrough', () => {
    const html = render('| a |\n| - |\n| 1 |\n\n~~gone~~');

    expect(html).toContain('<table>');
    expect(html).toContain('<del>gone</del>');
  });

  it('shows anything beyond paragraphs, emphasis and code as source text in limited mode', () => {
    const html = render('# Title\n\n- item\n\n**bold** and `code`', { limited: true });

    expect(html).not.toContain('<h1>');
    expect(html).not.toContain('<li>');
    expect(html).toContain('# Title');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<code>code</code>');
  });

  it('unwraps nested disallowed elements from Markdown itself', () => {
    const html = render('![alt](https://example.com/a.png)', { html: false });
    expect(html).not.toContain('<img');
  });
});
