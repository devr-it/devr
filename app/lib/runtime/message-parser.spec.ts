import * as fc from 'fast-check';
import { vi, it, expect, describe } from 'vitest';
import { ACTION_TAG, ARTIFACT_TAG, QUICK_ACTION_TAG, QUICK_ACTIONS_TAG } from './devr-markup';
import { StreamingMessageParser } from './message-parser';
import type { ActionCallbackData, ArtifactCallbackData, ParserCallbacks } from './message-parser';
import { everyCharacter, feed, messageWithCuts, recordEvents } from './parser-test-helpers';

/* ---------------------------------------------------------------- markup builders */

const wrapArtifact = (inner: string, attrs = `title="Demo"`) => `<${ARTIFACT_TAG} ${attrs}>${inner}</${ARTIFACT_TAG}>`;
const act = (attrs: string, inner: string) => `<${ACTION_TAG} ${attrs}>${inner}</${ACTION_TAG}>`;
const writeFile = (path: string, inner: string) => act(`type="file" filePath="${path}"`, inner);
const runShell = (inner: string) => act('type="shell"', inner);
const endArtifact = `</${ARTIFACT_TAG}>`;
const endAction = `</${ACTION_TAG}>`;

const defaultPlaceholder = (messageId: string, artifactId: string) =>
  ['<div class="__devrArtifact__"', `data-message-id="${messageId}"`, `data-artifact-id="${artifactId}"></div>`].join(
    ' ',
  );

/** A parser that writes "#" for each artifact, so expected display text stays short. */
const hashParser = (callbacks?: ParserCallbacks) =>
  new StreamingMessageParser({ callbacks, artifactElement: () => '#' });

/** Display text when the message grows by one character per call. */
const trickled = (text: string) => feed(hashParser(), text, everyCharacter(text));

/** Records closes only, returning the action payloads. */
function closedActions(message: string): ActionCallbackData['action'][] {
  const seen: ActionCallbackData['action'][] = [];
  new StreamingMessageParser({ callbacks: { onActionClose: (data) => seen.push(data.action) } }).parse('id', message);

  return seen;
}

const fileBodyAfterClose = (path: string, body: string) =>
  closedActions(wrapArtifact(writeFile(path, body)))[0]?.content;

/* ---------------------------------------------------------------- display text */

describe('display text outside artifacts', () => {
  it.each([
    'Just some words.',
    'An <i>inline</i> tag and a <br/> break',
    'Entities stay as typed: &amp; &lt;p&gt;',
    `A stray end tag ${endArtifact} is left alone`,
    `Near miss <${ARTIFACT_TAG}s>body${endArtifact}`,
    `Longer name <${ARTIFACT_TAG}X>body${endArtifact} end`,
    `Typo <devArtifact>body${endArtifact} end`,
    `Loose action ${runShell('pwd')} outside`,
    '<div class="__devrThought__">thinking aloud</div>',
  ])('leaves %j as it is, whole or one character at a time', (text) => {
    expect(new StreamingMessageParser().parse('id', text)).toBe(text);
    expect(trickled(text)).toBe(text);
  });

  it.each<[string, string]>([
    ['abc <', 'abc '],
    ['abc <de', 'abc '],
    [`abc <${ARTIFACT_TAG.slice(0, 6)}`, 'abc '],
    [`abc <${ARTIFACT_TAG}`, 'abc '],
    [`abc <${ARTIFACT_TAG} title="pending"`, 'abc '],
    [`abc <${QUICK_ACTIONS_TAG.slice(0, 8)}`, 'abc '],
    ['abc <q', 'abc <q'],
    ['abc <ul', 'abc <ul'],
    ['abc <devrx', 'abc <devrx'],
  ])('only keeps back a tail that may still become markup: %j', (text, shown) => {
    expect(new StreamingMessageParser().parse('id', text)).toBe(shown);
    expect(trickled(text)).toBe(shown);
  });

  it('lets kept-back text out once the next chunk rules out markup', () => {
    const reader = new StreamingMessageParser();

    expect(reader.parse('id', 'hi <')).toBe('hi ');
    expect(reader.parse('id', 'hi <em')).toBe('<em');
    expect(reader.parse('id', 'hi <em>yes</em>')).toBe('>yes</em>');
  });

  it('answers each call with only the new part, and nothing when the text did not grow', () => {
    const reader = new StreamingMessageParser();

    expect(reader.parse('id', 'one')).toBe('one');
    expect(reader.parse('id', 'one')).toBe('');
    expect(reader.parse('id', 'on')).toBe('');
    expect(reader.parse('id', 'one two')).toBe(' two');
  });

  it('keeps a thought block next to an artifact intact under uneven chunking', () => {
    const thought = '<div class="__devrThought__">plan</div>';
    const text = thought + wrapArtifact('\n```css\na{}\n```\n') + 'fin';
    const log = recordEvents();

    const shown = feed(new StreamingMessageParser({ callbacks: log.callbacks }), text, [5, 19, 33, 47]);

    expect(shown).toBe(thought + defaultPlaceholder('message', 'message-0') + 'fin');
    expect(log.events.map(([name]) => name)).toEqual(['onArtifactOpen', 'onArtifactClose']);
  });
});

/* ---------------------------------------------------------------- artifacts */

describe('artifacts', () => {
  it('swaps the whole artifact for the default placeholder and hides its inside', () => {
    const shown = new StreamingMessageParser().parse(
      'm7',
      `pre ${wrapArtifact('secret', 'title="X" id="dropped"')} post`,
    );

    expect(shown).toBe(`pre ${defaultPlaceholder('m7', 'm7-0')} post`);
  });

  it('uses the element factory it was given for the placeholder', () => {
    const factory = vi.fn((props: { messageId: string; artifactId?: string }) => `{${props.artifactId}}`);

    expect(new StreamingMessageParser({ artifactElement: factory }).parse('m7', `L${wrapArtifact('')}R`)).toBe(
      'L{m7-0}R',
    );
    expect(factory).toHaveBeenCalledExactlyOnceWith({ messageId: 'm7', artifactId: 'm7-0' });
  });

  it('reports open then close carrying title, type and an id derived from the message', () => {
    const log = recordEvents();

    new StreamingMessageParser({ callbacks: log.callbacks }).parse(
      'm7',
      wrapArtifact('', 'type="bundled" title="Kit" id="ignored"'),
    );

    const data = { messageId: 'm7', artifactId: 'm7-0', id: 'm7-0', title: 'Kit', type: 'bundled' };
    expect(log.events).toEqual([
      ['onArtifactOpen', data],
      ['onArtifactClose', data],
    ]);
  });

  it('counts artifacts per message, starting from zero for each message', () => {
    const ids: string[] = [];
    const reader = new StreamingMessageParser({ callbacks: { onArtifactOpen: (data) => ids.push(data.id) } });

    reader.parse('p', wrapArtifact('', 'title="1"') + wrapArtifact('', 'title="2"'));
    reader.parse('q', wrapArtifact(''));

    expect(ids).toEqual(['p-0', 'p-1', 'q-0']);
  });

  it('accepts an artifact with no title', () => {
    const opened: ArtifactCallbackData[] = [];
    const reader = new StreamingMessageParser({ callbacks: { onArtifactOpen: (data) => opened.push(data) } });

    reader.parse('id', `<${ARTIFACT_TAG}>body${endArtifact}`);

    expect(opened).toHaveLength(1);
    expect(opened[0].id).toBe('id-0');
    expect(opened[0].title).toBeUndefined();
    expect(opened[0].type).toBeUndefined();
  });

  it.each<[string, string, string]>([
    ['quoted ">"', `<${ARTIFACT_TAG} title="x > y">`, 'x > y'],
    ['single quotes', `<${ARTIFACT_TAG} title='Apostrophes'>`, 'Apostrophes'],
    ['newlines between attributes', `<${ARTIFACT_TAG}\n\ttitle="Wrapped"\n>`, 'Wrapped'],
    ['no quotes', `<${ARTIFACT_TAG} title=Plain>`, 'Plain'],
  ])('parses the title with %s', (_how, opening, title) => {
    const titles: string[] = [];

    const reader = new StreamingMessageParser({
      artifactElement: () => ``,
      callbacks: { onArtifactOpen: (data) => titles.push(data.title) },
    });

    expect(reader.parse('id', `<<${opening}${endArtifact}>>`)).toBe('<<>>');
    expect(titles).toEqual([title]);
  });

  it.each([
    ['in the tag name', ['start <devrArt', 'ifact title="T">', 'hidden', `${endArtifact} end`]],
    ['in an attribute value', ['start <devrArtifact ti', 'tle="T', '">hid', 'den<', `/devrArtifact> end`]],
    ['before the ">"', ['start <devrArtifact title="T"', '\n', '>', `hidden${endArtifact} end`]],
    ['in the end tag', ['start <devrArtifact title="T">hidden</devr', 'Artifact', '> end']],
  ])('ends up the same when an artifact is split %s', (_where, chunks) => {
    const log = recordEvents();
    const reader = new StreamingMessageParser({ callbacks: log.callbacks, artifactElement: () => '' });

    let sofar = '';
    let shown = '';

    for (const piece of chunks) {
      sofar += piece;
      shown += reader.parse('id', sofar);
    }

    expect(shown).toBe('start  end');
    expect(log.named('onArtifactOpen')).toHaveLength(1);
    expect(log.named('onArtifactClose')).toHaveLength(1);
  });

  it('keeps each message in its own state while another message is parsed', () => {
    const reader = hashParser();
    const opening = `<${ARTIFACT_TAG} title="Kept">`;

    expect(reader.parse('first', opening)).toBe('#');
    expect(reader.parse('second', 'unrelated')).toBe('unrelated');
    expect(reader.parse('first', `${opening}inside`)).toBe('');
    expect(reader.parse('first', `${opening}inside${endArtifact}!`)).toBe('!');
  });
});

/* ---------------------------------------------------------------- actions */

describe('actions', () => {
  it('opens and closes shell and file actions in document order with their payloads', () => {
    const log = recordEvents();

    new StreamingMessageParser({ callbacks: log.callbacks }).parse(
      'id',
      wrapArtifact(`${runShell('  pnpm i  ')}\n${writeFile('main.ts', '\nbody\n')}`),
    );

    const where = { messageId: 'id', artifactId: 'id-0' };
    expect(log.events).toEqual([
      ['onArtifactOpen', expect.objectContaining({ id: 'id-0' })],
      ['onActionOpen', { ...where, actionId: '0', action: { type: 'shell', content: '' } }],
      ['onActionClose', { ...where, actionId: '0', action: { type: 'shell', content: 'pnpm i' } }],
      ['onActionOpen', { ...where, actionId: '1', action: { type: 'file', filePath: 'main.ts', content: '' } }],
      ['onActionClose', { ...where, actionId: '1', action: { type: 'file', filePath: 'main.ts', content: 'body\n' } }],
      ['onArtifactClose', expect.objectContaining({ id: 'id-0' })],
    ]);
  });

  it('keeps one action counter for the whole message across artifacts', () => {
    const pairs: string[] = [];

    const reader = new StreamingMessageParser({
      callbacks: { onActionClose: (data) => pairs.push(`${data.artifactId}:${data.actionId}`) },
    });

    reader.parse('z', wrapArtifact(runShell('1')) + wrapArtifact(runShell('2') + runShell('3')));

    expect(pairs).toEqual(['z-0:0', 'z-1:1', 'z-1:2']);
  });

  it('finds the file path whether the attribute is written filePath or filepath', () => {
    expect(closedActions(wrapArtifact(act('type="file" filepath="lower.ts"', 'y')))).toEqual([
      { type: 'file', filePath: 'lower.ts', content: 'y\n' },
    ]);
  });

  it('treats an artifact end tag inside an action body as plain content', () => {
    expect(fileBodyAfterClose('guide.md', `before ${endArtifact} after`)).toBe(`before ${endArtifact} after\n`);
  });

  it('reports start actions and unknown action types with their trimmed bodies', () => {
    expect(closedActions(wrapArtifact(act('type="start"', ' pnpm dev ') + act('type="publish"', 'now')))).toEqual([
      { type: 'start', content: 'pnpm dev' },
      { type: 'publish', content: 'now' },
    ]);
  });

  it('still reports a file action that lacks a path instead of failing', () => {
    const log = recordEvents({ stream: true });
    const text = wrapArtifact(act('type="file"', '\nlost path\n'));

    expect(() => feed(new StreamingMessageParser({ callbacks: log.callbacks }), text, [30, 45])).not.toThrow();
    expect(log.named('onActionClose')).toEqual([
      [
        'onActionClose',
        expect.objectContaining({ action: { type: 'file', filePath: undefined, content: 'lost path\n' } }),
      ],
    ]);
  });

  it('drops loose text and unknown tags between actions without showing them', () => {
    const log = recordEvents();
    const reader = new StreamingMessageParser({ callbacks: log.callbacks, artifactElement: () => '' });

    expect(reader.parse('id', wrapArtifact(`chatter <u>u</u> <${ACTION_TAG}Z> ${runShell('ls')} trailing`))).toBe('');
    expect(log.named('onActionClose')).toHaveLength(1);
  });
});

/* ---------------------------------------------------------------- file bodies */

describe('file body clean-up', () => {
  it('unwraps a single fence around code but leaves Markdown files fenced (property)', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z]{1,10}$/),
        fc.constantFrom('', 'ts', 'python'),
        fc.constantFrom('a.js', 'lib/b.tsx', 'c.py'),
        (word, lang, codePath) => {
          const code = `let ${word} = 1;\nconsole.log(${word});`;
          const fenced = `\`\`\`${lang}\n${code}\n\`\`\``;

          expect(fileBodyAfterClose(codePath, fenced)).toBe(`${code}\n`);
          expect(fileBodyAfterClose('docs/intro.md', fenced)).toBe(`${fenced}\n`);
          expect(fileBodyAfterClose('UPPER.MD', `\n\n${fenced}\n`)).toBe(`${fenced}\n`);
        },
      ),
    );
  });

  it.each([
    ['closing fence on the code line', '```ts\nlet a = 0;```'],
    ['content after the closing fence', '```ts\nlet a = 0;\n```\ntrailer'],
    ['nothing between the fences', '```ts\n```'],
    ['a fence label with a space', '```ts file=a\nlet a = 0;\n```'],
  ])('does not unwrap with %s', (_case, body) => {
    expect(fileBodyAfterClose('x.ts', body)).toBe(`${body}\n`);
  });

  it('turns &lt; and &gt; back into brackets except in Markdown', () => {
    expect(fileBodyAfterClose('page.html', '&lt;p&gt;hi&lt;/p&gt;')).toBe('<p>hi</p>\n');
    expect(fileBodyAfterClose('page.md', '&lt;p&gt;')).toBe('&lt;p&gt;\n');
  });

  it('trims shell bodies and adds no trailing newline', () => {
    expect(closedActions(wrapArtifact(runShell('\n\t echo ok \n')))).toEqual([{ type: 'shell', content: 'echo ok' }]);
  });
});

/* ---------------------------------------------------------------- streaming */

describe('streaming a file while it is written', () => {
  const head = `<${ARTIFACT_TAG} title="S"><${ACTION_TAG} type="file" filePath="out.txt">`;

  it('streams the body without any part of an end tag that is still arriving', () => {
    for (let cut = 1; cut < endAction.length; cut++) {
      const streamed: ActionCallbackData[] = [];
      const closed: string[] = [];

      const reader = new StreamingMessageParser({
        callbacks: {
          onActionStream: (data) => streamed.push(data),
          onActionClose: (data) => closed.push(data.action.content),
        },
      });

      reader.parse('id', `${head}abc${endAction.slice(0, cut)}`);
      expect(streamed).toEqual([
        {
          messageId: 'id',
          artifactId: 'id-0',
          actionId: '0',
          action: { type: 'file', filePath: 'out.txt', content: 'abc' },
        },
      ]);

      reader.parse('id', `${head}abc${endAction}${endArtifact}`);
      expect(closed).toEqual(['abc\n']);
    }
  });

  it('emits a stream event only when the visible content changes', () => {
    const contents: string[] = [];

    const reader = new StreamingMessageParser({
      callbacks: { onActionStream: (d) => contents.push(d.action.content) },
    });

    for (const sofar of [head, `${head}A\n`, `${head}A\n`, `${head}A\nB`]) {
      reader.parse('id', sofar);
    }

    expect(contents).toEqual(['A\n', 'A\nB']);
  });

  it('never streams non-file actions', () => {
    const onActionStream = vi.fn();
    const reader = new StreamingMessageParser({ callbacks: { onActionStream } });

    reader.parse('id', `<${ARTIFACT_TAG} title="S"><${ACTION_TAG} type="shell">echo hal`);

    expect(onActionStream).not.toHaveBeenCalled();
  });

  it('closes exactly once with the same content for any chunking, streaming only prefixes (property)', () => {
    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[a-z0-9 &;<>]{1,20}$/), { minLength: 1, maxLength: 4 }),
        fc.uniqueArray(fc.nat({ max: 180 }), { maxLength: 20 }),
        (lines, cuts) => {
          const body = lines.join('\n').trim();
          const closed: string[] = [];
          const streamed: string[] = [];

          feed(
            new StreamingMessageParser({
              callbacks: {
                onActionClose: (d) => closed.push(d.action.content),
                onActionStream: (d) => streamed.push(d.action.content),
              },
            }),
            `${head}${body}${endAction}${endArtifact}`,
            cuts,
          );

          const final = `${body.replaceAll('&lt;', '<').replaceAll('&gt;', '>')}\n`;
          expect(closed).toEqual([final]);
          expect(streamed.every((partial) => final.startsWith(partial.trim()))).toBe(true);
        },
      ),
    );
  });
});

/* ---------------------------------------------------------------- quick actions */

describe('quick action blocks', () => {
  const button = (attrs: string, label: string) => `<${QUICK_ACTION_TAG} ${attrs}>${label}</${QUICK_ACTION_TAG}>`;
  const blockOf = (...buttons: string[]) => `<${QUICK_ACTIONS_TAG}>\n${buttons.join('\n')}\n</${QUICK_ACTIONS_TAG}>`;
  const marker = 'class="__devrQuickAction__" data-devr-quick-action="true"';

  const sample = blockOf(
    button('type="implement" auto="true" message="Ship it"', 'Ship'),
    button('type="file" path="app/main.ts"', 'Main file'),
  );
  const sampleHtml = [
    `<div ${marker}>`,
    `<button ${marker} data-type="implement" data-message="Ship it" data-path="" data-href="">Ship</button>`,
    `<button ${marker} data-type="file" data-message="" data-path="app/main.ts" data-href="">Main file</button>`,
    '</div>',
  ].join('');

  it('turns a finished block into buttons in place', () => {
    expect(new StreamingMessageParser().parse('id', `Options:\n${sample}\nbye`)).toBe(`Options:\n${sampleHtml}\nbye`);
  });

  it('waits for the end of a block rather than showing raw tags', () => {
    const text = `Options:\n${sample}`;
    const reader = new StreamingMessageParser();

    expect(reader.parse('id', text.slice(0, 55))).toBe('Options:\n');
    expect(reader.parse('id', text)).toBe(sampleHtml);
    expect(trickled(text)).toBe(`Options:\n${sampleHtml}`);
  });

  it('renders a block with no buttons as an empty container', () => {
    expect(new StreamingMessageParser().parse('id', `<${QUICK_ACTIONS_TAG}></${QUICK_ACTIONS_TAG}>`)).toBe(
      `<div ${marker}></div>`,
    );
  });

  it('gives up on an unclosed block once it is longer than a block may be, showing it as text', () => {
    const text = `<${QUICK_ACTIONS_TAG}>${'y'.repeat(8500)}`;
    const reader = new StreamingMessageParser();

    expect(reader.parse('id', text.slice(0, 700))).toBe('');
    expect(reader.parse('id', text)).toBe(text);
  });
});

/* ---------------------------------------------------------------- sessions and chunking */

describe('sessions', () => {
  it('forgets every message on reset, so a re-parse reports again with the same ids', () => {
    const ids: string[] = [];
    const reader = new StreamingMessageParser({ callbacks: { onArtifactOpen: (d) => ids.push(d.id) } });
    const text = wrapArtifact(writeFile('k.ts', 'k'));

    reader.parse('id', text);
    reader.parse('id', text);
    expect(ids).toEqual(['id-0']);

    reader.reset();
    reader.parse('id', text);
    expect(ids).toEqual(['id-0', 'id-0']);
  });
});

describe('independence from chunk boundaries', () => {
  const fragment = fc.oneof(
    fc.stringMatching(/^[a-z\n </>]{0,10}$/),
    fc.constantFrom(
      `<${ARTIFACT_TAG} title="F" type="bundled">`,
      `<${ARTIFACT_TAG}\ntitle='G'>`,
      endArtifact,
      `<${ACTION_TAG} type="shell">`,
      `<${ACTION_TAG} type="file" filePath="w/x.ts">`,
      endAction,
      '```js\nlet q = 2;\n```',
      '&lt;q&gt;',
      `<${QUICK_ACTIONS_TAG}><${QUICK_ACTION_TAG} type="message" message="Yo">Yo</${QUICK_ACTION_TAG}></${QUICK_ACTIONS_TAG}>`,
      `<${QUICK_ACTIONS_TAG}>`,
      '<div class="__devrThought__">',
      `<${ARTIFACT_TAG}z>`,
      '<',
      '<dev',
    ),
  );

  it('matches a one-shot parse in text and events for random cut points (property)', () => {
    fc.assert(
      fc.property(messageWithCuts(fragment), ({ input, cuts }) => {
        const once = recordEvents();
        const pieces = recordEvents();
        const wholeText = new StreamingMessageParser({ callbacks: once.callbacks }).parse('message', input);

        expect(feed(new StreamingMessageParser({ callbacks: pieces.callbacks }), input, cuts)).toBe(wholeText);
        expect(pieces.events).toEqual(once.events);
      }),
      { numRuns: 300 },
    );
  });

  it('matches a one-shot parse when a full reply arrives a character at a time', () => {
    const reply = [
      'Hello <b>there</b> ',
      wrapArtifact(runShell('pnpm add zod') + writeFile('lib/z.ts', '```ts\nexport {};\n```'), 'title="Z"'),
      ` and <${QUICK_ACTIONS_TAG}><${QUICK_ACTION_TAG} type="message" message="Again">Again</${QUICK_ACTION_TAG}></${QUICK_ACTIONS_TAG}>`,
    ].join('');

    const once = recordEvents();
    const pieces = recordEvents();
    const wholeText = new StreamingMessageParser({ callbacks: once.callbacks }).parse('message', reply);

    const trickledText = feed(
      new StreamingMessageParser({ callbacks: pieces.callbacks }),
      reply,
      everyCharacter(reply),
    );

    expect(trickledText).toBe(wholeText);
    expect(pieces.events).toEqual(once.events);
    expect(once.events.map(([name]) => name)).toEqual([
      'onArtifactOpen',
      'onActionOpen',
      'onActionClose',
      'onActionOpen',
      'onActionClose',
      'onArtifactClose',
    ]);
  });
});
