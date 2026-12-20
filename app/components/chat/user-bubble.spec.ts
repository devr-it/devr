import { describe, expect, it } from 'vitest';
import { characterCount, userBubbleModel, visibleUserText } from './user-bubble';
import { BRIEF_DOCUMENT_NAME } from '~/lib/team/brief';
import { documentBlock } from '~/lib/team/documents';

describe('visibleUserText', () => {
  it('removes the model and provider header and artifact markup', () => {
    const raw = '[Model: m]\n\n[Provider: p]\n\nhello<devrArtifact id="a" title="t">x</devrArtifact> there';
    expect(visibleUserText(raw)).toBe('hello there');
  });
});

describe('characterCount', () => {
  it('rounds to thousands from 1000 up', () => {
    expect(characterCount(999)).toBe('999 characters');
    expect(characterCount(1499)).toBe('1k characters');
    expect(characterCount(2500)).toBe('3k characters');
  });
});

describe('userBubbleModel', () => {
  it('collects images, document and PDF chips, and the brief separately', () => {
    const text = 'build it' + documentBlock('notes.md', 'abc') + documentBlock(BRIEF_DOCUMENT_NAME, '# Brief');

    const model = userBubbleModel(undefined, [
      { type: 'text', text },
      { type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AA' },
      { type: 'file', mediaType: 'application/pdf', url: 'data:application/pdf;base64,AA', filename: 'spec.pdf' },
      { type: 'file', mediaType: 'application/pdf', url: 'data:application/pdf;base64,AA' },
    ]);

    expect(model.text).toBe('build it');
    expect(model.imageUrls).toEqual(['data:image/png;base64,AA']);
    expect(model.chips).toEqual([
      { name: 'notes.md', detail: '3 characters', icon: 'i-ph:file-text' },
      { name: 'spec.pdf', detail: 'PDF', icon: 'i-ph:file-pdf' },
      { name: 'document.pdf', detail: 'PDF', icon: 'i-ph:file-pdf' },
    ]);
    expect(model.brief?.body).toBe('# Brief');
  });

  it('reads legacy string content when parts are missing', () => {
    expect(userBubbleModel('[Model: m]\n\nhi', undefined)).toMatchObject({ text: 'hi', imageUrls: [], chips: [] });
  });
});
