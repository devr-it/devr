import { describe, expect, it } from 'vitest';
import {
  chatToMarkdown,
  documentBlock,
  documentKind,
  docxXmlToText,
  DOCUMENT_ONLY_REQUEST,
  splitDocuments,
  titleFromMessage,
} from './documents';

describe('documents', () => {
  it('recognises document files', () => {
    expect(documentKind('PRD.md')).toBe('text');
    expect(documentKind('brief.docx')).toBe('word');
    expect(documentKind('spec.PDF')).toBe('pdf');
    expect(documentKind('photo.png')).toBeNull();
  });

  it('wraps and unwraps documents in a message', () => {
    const message = `Build this${documentBlock('prd.md', '# Fuel app\n\nDrivers pay at the pump.')}`;
    const { text, documents } = splitDocuments(message);

    expect(text).toBe('Build this');
    expect(documents).toEqual([
      {
        name: 'prd.md',
        chars: '# Fuel app\n\nDrivers pay at the pump.'.length,
        title: 'Fuel app',
        body: '# Fuel app\n\nDrivers pay at the pump.',
      },
    ]);
  });

  it('keeps a closing tag inside a document from ending the block', () => {
    const { documents, text } = splitDocuments(documentBlock('x"<y>.md', 'a </devr-document> b'));

    expect(documents).toHaveLength(1);
    expect(documents[0].name).toBe('xy.md');
    expect(text).toBe('');
  });

  it('titles a project after an attached document when nothing was typed', () => {
    expect(titleFromMessage(`${DOCUMENT_ONLY_REQUEST}${documentBlock('fuel-prd.md', '## Fuel card app\n\nx')}`)).toBe(
      'Fuel card app',
    );
    expect(titleFromMessage(`Make a dashboard${documentBlock('fuel-prd.md', '# Fuel')}`)).toBe('Make a dashboard');
    expect(titleFromMessage(documentBlock('notes-v2.txt', 'ok'))).toBe('notes-v2');
  });

  it('reads Word paragraphs', () => {
    const xml =
      '<w:body><w:p><w:r><w:t>Goals</w:t></w:r></w:p><w:p><w:r><w:t>Fast &amp; simple</w:t><w:tab/><w:t>v1</w:t></w:r></w:p></w:body>';

    expect(docxXmlToText(xml)).toBe('Goals\nFast & simple\tv1');
  });

  it('exports a conversation as markdown', () => {
    const markdown = chatToMarkdown({
      title: 'Fuel app',
      exportedAt: new Date('2026-12-14T10:00:00Z'),
      memory: '# Fuel app\n\n## Tasks\n- [x] Login',
      messages: [
        {
          id: '1',
          role: 'user',
          parts: [
            { type: 'text', text: `[Model: m]\n\n[Provider: Anthropic]\n\nBuild it${documentBlock('prd.md', 'PRD')}` },
          ],
        },
        {
          id: '2',
          role: 'assistant',
          parts: [
            {
              type: 'text',
              text: 'Done.<devrArtifact id="a" title="t"><devrAction type="file" filePath="/home/project/src/App.tsx">x</devrAction></devrArtifact>',
            },
          ],
        },
        { id: '3', role: 'user', parts: [{ type: 'text', text: 'secret retry' }], metadata: { flags: ['hidden'] } },
      ] as never,
    });

    expect(markdown).toContain('# Fuel app\n\n_Exported from Devr on 2026-12-14._');
    expect(markdown).toContain('## Project memory\n\n### Fuel app');
    expect(markdown).toContain('### You\n\nBuild it\n\n> Attached: prd.md');
    expect(markdown).toContain('### Devr\n\nDone.\n\nChanged: `src/App.tsx`');
    expect(markdown).not.toContain('secret retry');
    expect(markdown).not.toContain('[Model:');
  });
});
