import * as fc from 'fast-check';
import { it, expect, describe } from 'vitest';
import type { FileMap } from './constants';
import * as llmUtils from './utils';
import * as defaults from '~/utils/constants';

const BASE = '/home/project';
const FALLBACK_MODEL = defaults.DEFAULT_MODEL;
const FALLBACK_PROVIDER = defaults.DEFAULT_PROVIDER.name;

const withMarkers = (modelId: string, service: string, text: string) =>
  `[Model: ${modelId}]\n\n[Provider: ${service}]\n\n${text}`;

const photo = { type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,iVBOR' };
const src = (content: string) => ({ type: 'file' as const, content, isBinary: false });
const props = (message: unknown) => llmUtils.extractPropertiesFromMessage(message as never);

describe('reading markers from a plain string message', () => {
  it('extracts model and provider and strips both markers', () => {
    expect(props({ role: 'user', content: withMarkers('mx-2', 'Initech', 'draw a chart') })).toEqual({
      model: 'mx-2',
      provider: 'Initech',
      content: 'draw a chart',
    });
  });

  it('uses the defaults when no markers are present', () => {
    expect(props({ role: 'user', content: 'just words' })).toEqual({
      model: FALLBACK_MODEL,
      provider: FALLBACK_PROVIDER,
      content: 'just words',
    });
  });

  it('ignores a model marker that does not open the text', () => {
    const text = 'compare with [Model: late-1]\n\n please';
    const read = props({ role: 'user', content: text });

    expect([read.model, read.content]).toEqual([FALLBACK_MODEL, text]);
  });

  it('accepts and strips a provider marker in the middle of the text', () => {
    const read = props({ role: 'user', content: 'start [Provider: Umbrella]\n\nend' });

    expect([read.provider, read.content]).toEqual(['Umbrella', 'start end']);
  });

  it.each([[undefined], [null], ['']])('treats missing content %j as empty', (content) => {
    const read = props({ role: 'user', content });

    expect(read.content).toBe('');
    expect(read.model).toBe(FALLBACK_MODEL);
    expect(read.provider).toBe(FALLBACK_PROVIDER);
  });
});

describe('reading markers from part lists', () => {
  it('joins the cleaned text and keeps the cleaned parts for both message shapes', () => {
    const ident = fc.stringMatching(/^[a-z][a-z0-9-]{0,12}$/);
    const phrase = fc.stringMatching(/^[A-Za-z0-9 ;:]{0,25}$/);

    fc.assert(
      fc.property(
        ident,
        ident,
        fc.array(phrase, { minLength: 1, maxLength: 5 }),
        fc.boolean(),
        (m, p, texts, legacy) => {
          const parts = texts.flatMap((t, idx) => [{ type: 'text', text: idx ? t : withMarkers(m, p, t) }, photo]);
          const read = props(legacy ? { role: 'user', content: parts } : { role: 'user', parts });

          expect([read.model, read.provider, read.content]).toEqual([m, p, texts.join('')]);
          expect(read.parts).toEqual(texts.flatMap((t) => [{ type: 'text', text: t }, photo]));
        },
      ),
    );
  });

  it('reads markers only from the first text part yet removes them everywhere', () => {
    const read = props({
      role: 'user',
      parts: [
        { type: 'text', text: 'hello ' },
        { type: 'text', text: withMarkers('ignored-model', 'IgnoredCo', 'world') },
      ],
    });

    expect(read).toMatchObject({ model: FALLBACK_MODEL, provider: FALLBACK_PROVIDER, content: 'hello world' });
  });

  it('passes non-text parts through unchanged and in place', () => {
    const oldStyleImage = { type: 'image_url', image_url: { url: 'data:image/gif;base64,R0' } };
    const read = props({ role: 'user', content: [oldStyleImage, { type: 'text', text: '[Model: tiny]\n\nlook' }] });

    expect(read.parts?.[0]).toBe(oldStyleImage);
    expect(read.parts?.map((part) => part.type)).toEqual(['image_url', 'text']);
    expect([read.model, read.content]).toEqual(['tiny', 'look']);
  });

  it('leaves the input parts untouched', () => {
    const original = withMarkers('q', 'r', 's');
    const parts = [{ type: 'text', text: original }];

    props({ role: 'user', parts });
    expect(parts).toEqual([{ type: 'text', text: original }]);
  });
});

describe('simplifyDevrActions', () => {
  it('replaces each file action body with an ellipsis while keeping the tags', () => {
    const source =
      '<devrAction type="file" filePath="one.js">let one = 1;</devrAction>\n' +
      '<devrAction filePath="two.js" type="file">\nfirst\nsecond\n</devrAction>';

    const out = llmUtils.simplifyDevrActions(source);

    expect(out).not.toMatch(/let one|first|second/);
    expect(out).toContain('<devrAction type="file" filePath="one.js">');
    expect(out).toContain('<devrAction filePath="two.js" type="file">');
    expect(out.split('...').length - 1).toBe(2);
    expect(out.split('</devrAction>').length - 1).toBe(2);
  });

  it('does not alter non-file actions or surrounding prose', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z0-9 -]{0,18}$/), (body) => {
        const text = `note: <devrAction type="start">${body}</devrAction> and <devrAction type="shell">${body}</devrAction>`;
        expect(llmUtils.simplifyDevrActions(text)).toBe(text);
      }),
    );
  });

  it('gives the same result when applied twice', () => {
    const first = llmUtils.simplifyDevrActions('<devrAction type="file" filePath="k.md">content</devrAction>');
    expect(llmUtils.simplifyDevrActions(first)).toBe(first);
  });
});

describe('createFilesContext artifact', () => {
  const tree: FileMap = {
    [`${BASE}/README.md`]: src('# Title'),
    [`${BASE}/lib`]: { type: 'folder' },
    [`${BASE}/lib/util.ts`]: src('export {};\n// end'),
    [`${BASE}/node_modules/pkg/main.js`]: src('THIRD-PARTY'),
    [`${BASE}/.git/config`]: src('GIT-CONFIG'),
    [`${BASE}/yarn-lock.json`]: src('LOCKDATA'),
    [`${BASE}/server.log`]: src('LOGDATA'),
    [`${BASE}/dist/bundle.js`]: src('BUILT'),
    [`${BASE}/removed.ts`]: undefined,
  };

  const OPEN = '<devrArtifact id="code-content" title="Code Content" >';

  it('emits one artifact holding a file action per kept file', () => {
    const ctx = llmUtils.createFilesContext(tree);

    expect(ctx.startsWith(`${OPEN}\n`)).toBe(true);
    expect(ctx.endsWith('\n</devrArtifact>')).toBe(true);
    expect(ctx).toContain(`<devrAction type="file" filePath="${BASE}/README.md"># Title</devrAction>`);
    expect(ctx).toContain(`<devrAction type="file" filePath="${BASE}/lib/util.ts">export {};\n// end</devrAction>`);
    expect(ctx.split('<devrAction ').length - 1).toBe(2);
  });

  it('omits folders, empty entries, vendored code, git data, build output, locks and logs', () => {
    const ctx = llmUtils.createFilesContext(tree);

    for (const absent of ['THIRD-PARTY', 'GIT-CONFIG', 'LOCKDATA', 'LOGDATA', 'BUILT', `filePath="${BASE}/lib"`]) {
      expect(ctx.includes(absent)).toBe(false);
    }
  });

  it('can show paths relative to the project root', () => {
    const ctx = llmUtils.createFilesContext(tree, true);

    expect(ctx).toContain('filePath="README.md"');
    expect(ctx).toContain('filePath="lib/util.ts"');
    expect(ctx.includes(BASE)).toBe(false);
  });

  it('copes with files outside the project root', () => {
    const ctx = llmUtils.createFilesContext({ '/var/data/info.txt': src('INFO'), '/trace.log': src('TRACE') }, true);

    expect(ctx).toContain('filePath="var/data/info.txt">INFO');
    expect(ctx.includes('TRACE')).toBe(false);
  });

  it('returns an empty artifact when there are no files', () => {
    expect(llmUtils.createFilesContext({})).toBe(`${OPEN}\n\n</devrArtifact>`);
  });
});

describe('extractCurrentContext lookup', () => {
  const nothing = { summary: undefined, codeContext: undefined };
  const legacyReply = (annotations: unknown[]) => ({ role: 'assistant', content: 'reply', annotations });
  const partsReply = (parts: unknown[]) => ({ role: 'assistant', parts });
  const summaryOf = (text: string) => ({ type: 'chatSummary', summary: text });

  it('returns nothing when there is no annotated assistant reply', () => {
    for (const history of [
      [],
      [{ role: 'user', content: 'yo' }],
      [legacyReply([])],
      [partsReply([{ type: 'text', text: 'no data' }])],
    ]) {
      expect(llmUtils.extractCurrentContext(history)).toEqual(nothing);
    }
  });

  it('picks up a summary or code context from legacy annotations', () => {
    const recap = { ...summaryOf('a blog'), chatId: 'chat-9' };
    const files = { type: 'codeContext', files: ['app/root.tsx'] };

    expect(llmUtils.extractCurrentContext([legacyReply([recap])])).toEqual({ summary: recap, codeContext: undefined });
    expect(llmUtils.extractCurrentContext([legacyReply([files])])).toEqual({ summary: undefined, codeContext: files });
  });

  it('picks up both kinds from data parts too', () => {
    const fromSummary = llmUtils.extractCurrentContext([
      partsReply([{ type: 'data-chatSummary', data: { summary: 'store' } }]),
    ]);
    const fromCode = llmUtils.extractCurrentContext([
      partsReply([{ type: 'data-codeContext', data: { files: ['y.ts'] } }]),
    ]);

    expect(fromSummary.summary).toEqual(summaryOf('store'));
    expect(fromCode.codeContext).toEqual({ type: 'codeContext', files: ['y.ts'] });
  });

  it('ignores malformed annotations ahead of a valid one', () => {
    const found = llmUtils.extractCurrentContext([legacyReply([undefined, 7, 'str', { nope: 1 }, summaryOf('valid')])]);
    expect(found.summary).toEqual(summaryOf('valid'));
  });

  it('considers only the latest assistant reply', () => {
    const history = [
      legacyReply([summaryOf('old')]),
      { role: 'user', content: 'next' },
      legacyReply([summaryOf('new')]),
      { role: 'user', content: 'again' },
    ];

    expect(llmUtils.extractCurrentContext(history).summary).toEqual(summaryOf('new'));
  });

  it('keeps the first annotation of each kind regardless of order', () => {
    const files = { type: 'codeContext', files: ['z.ts'] };

    expect(llmUtils.extractCurrentContext([legacyReply([files, summaryOf('first'), summaryOf('second')])])).toEqual({
      summary: summaryOf('first'),
      codeContext: files,
    });
    expect(llmUtils.extractCurrentContext([legacyReply([summaryOf('first'), files])])).toEqual({
      summary: summaryOf('first'),
      codeContext: files,
    });
  });
});
