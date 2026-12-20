import * as fc from 'fast-check';
import { vi, expect, it as scenario, describe as group } from 'vitest';
import type { ActionCallback, ArtifactCallback } from './markup-decoder';
import { observe, recordEvents, feed, everyCharacter, messageWithCuts } from './parser-test-helpers';
import { ReplyDecoder as Parser } from './reply-decoder';
import * as constants from '~/utils/constants';

const ROOT = constants.WORK_DIR;
const TICKS = '`'.repeat(3);

/** A complete Markdown code block. */
const block = (language: string, ...rows: string[]) => `${TICKS}${language}\n${rows.join('\n')}\n${TICKS}`;

const inProject = (relative: string) => `${ROOT}/${relative}`;

type ClosedAction = Parameters<ActionCallback>[0]['action'];

/** Parses one message in a single call and collects what the chat would see. */
function runOnce(message: string, isFinal = false) {
  const log = recordEvents();
  const parser = new Parser({ onEvent: observe(log.callbacks), artifactElement: () => '<ART>' });
  const shown = parser.parse('reply-1', message, isFinal);
  const actions = log.named('actionFinished').map(([, payload]) => (payload as Parameters<ActionCallback>[0]).action);
  const artifacts = log.named('artifactStarted').map(([, payload]) => payload as Parameters<ArtifactCallback>[0]);

  return { shown, actions, artifacts, titles: artifacts.map((artifact) => artifact.title), all: log.events };
}

const fileAction = (relative: string, content: string): ClosedAction => ({
  type: 'file',
  filePath: inProject(relative),
  content,
});

const describeAction = (action: ClosedAction) => (action.type === 'file' ? action.filePath : action.type);

group('explicit artifact markup', () => {
  scenario('is parsed the same way the plain streaming parser does', () => {
    const message =
      'Starting. <devrArtifact title="Notes app"><devrAction type="shell">pnpm add zod</devrAction></devrArtifact> Ready.';

    const outcome = runOnce(message);

    expect(outcome.shown).toBe('Starting. <ART> Ready.');
    expect(outcome.titles).toStrictEqual(['Notes app']);
    expect(outcome.actions).toStrictEqual([{ type: 'shell', content: 'pnpm add zod' }]);
  });

  scenario('emits nothing new when an already final message is parsed again', () => {
    const parser = new Parser();
    const message = `Install it:\n${block('sh', 'pnpm install')}`;

    expect(parser.parse('again', message, true).length).toBeGreaterThan(0);
    expect(parser.parse('again', message, true)).toBe('');
    expect(parser.parse('again', message)).toBe('');
  });
});

group('file writes printed as text tool calls', () => {
  const pipeCall = '<|tool_call_start|>write(path="docs/intro.txt", content="hello\\nworld")<|tool_call_end|>';
  const tagCall = '<tool_call><function=write>{"path":"docs/outro.txt","content":"bye"}</function></tool_call>';
  const mixed = `Lead ${pipeCall} middle ${tagCall} tail`;

  scenario('become one file action each, whatever chunking the stream used', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: 1, max: mixed.length }), { maxLength: 18 }), (cuts) => {
        const closeSpy = vi.fn<ActionCallback>();
        const parser = new Parser({ onEvent: observe({ actionFinished: closeSpy }), artifactElement: () => '<ART>' });

        expect(feed(parser, mixed, cuts, true)).toBe('Lead <ART> middle <ART> tail');
        expect(closeSpy.mock.calls.map(([payload]) => payload.action)).toStrictEqual([
          fileAction('docs/intro.txt', 'hello\nworld\n'),
          fileAction('docs/outro.txt', 'bye\n'),
        ]);
      }),
      { examples: [[everyCharacter(mixed)]] },
    );
  });

  scenario('name the artifact after the written file', () => {
    expect(runOnce(pipeCall).titles).toStrictEqual(['intro.txt']);
    expect(runOnce(tagCall).titles).toStrictEqual(['outro.txt']);
  });

  scenario('escape a closing action tag in Markdown content but not in plain text', () => {
    const call = (target: string) =>
      `<|tool_call_start|>write(path="${target}", content="p </devrAction> q")<|tool_call_end|>`;

    expect(runOnce(call('README.md')).actions).toStrictEqual([fileAction('README.md', 'p &lt;/devrAction> q\n')]);
    expect(runOnce(call('notes.txt')).actions).toStrictEqual([fileAction('notes.txt', 'p </devrAction> q\n')]);
  });

  scenario('hold an unfinished call while streaming and explain it once the reply is final', () => {
    const closeSpy = vi.fn<ActionCallback>();
    const parser = new Parser({ onEvent: observe({ actionFinished: closeSpy }) });
    const partial = 'Working on it <tool_call><function=write>';

    expect(parser.parse('half', partial)).toBe('Working on it ');
    expect(parser.parse('half', partial, true)).toMatch(/a form Devr cannot read/);
    expect(closeSpy).toHaveBeenCalledTimes(0);
  });
});

group('code blocks introduced by a file name', () => {
  const code = 'export const answer = 42;';

  scenario.each([
    ['a bare path line', 'lib/format/date.ts:\n\n', 'lib/format/date.ts'],
    ['a path line after some prose', 'We start with the hook.\n\nhooks/useClock.ts:\n', 'hooks/useClock.ts'],
    ['"create a new file named"', 'Create a new file named web/router.js:\n\n', 'web/router.js'],
    ['a quoted name', 'Add a file called `env.d.ts`:\n\n', 'env.d.ts'],
    ['"here is"', 'Here is layout.css:\n\n', 'layout.css'],
    ['"modify"', 'Modify api.ts:\n\n', 'api.ts'],
    ['a bold Markdown heading', '## **pages/About.tsx**\n', 'pages/About.tsx'],
    ['a leading slash', '/lib/math.ts:\n', 'lib/math.ts'],
    ['the absolute project path', `${inProject('lib/math.ts')}:\n`, 'lib/math.ts'],
    ['"write to"', 'Write to store/cart.ts:\n\n', 'store/cart.ts'],
  ])('saves the block into the file named by %s', (_label, intro, target) => {
    const outcome = runOnce(intro + block('ts', code));

    expect(outcome.actions).toStrictEqual([fileAction(target, `${code}\n`)]);
    expect(outcome.titles).toStrictEqual([target.split('/').at(-1)]);
  });

  scenario.each([
    ['a line comment', '// filename: lib/greet.js'],
    ['a hash comment', '# path: lib/greet.js'],
    ['an HTML comment', '<!-- file: lib/greet.js -->'],
    ['a block comment', '/* file: lib/greet.js */'],
  ])('saves the block into the file named by %s on its first row, dropping that row', (_label, header) => {
    const outcome = runOnce(`Your greeter:\n\n${block('js', header, 'export const hi = "hi";')}`);

    expect(outcome.actions).toStrictEqual([fileAction('lib/greet.js', 'export const hi = "hi";\n')]);
  });

  scenario('saves any well-formed file name and body (property)', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z][a-z0-9_]{0,15}$/),
        fc.stringMatching(/^[a-z][a-z0-9]{0,15}$/),
        fc.constantFrom('js', 'ts', 'css', 'tsx'),
        (stem, ident, extension) => {
          const body = `const v_${ident} = 7;`;
          const outcome = runOnce(`Create a new file called modules/${stem}.${extension}:\n\n${block('', body)}`);

          expect(outcome.actions).toStrictEqual([fileAction(`modules/${stem}.${extension}`, `${body}\n`)]);
        },
      ),
      { numRuns: 60 },
    );
  });

  scenario('keeps the surrounding prose and swaps only the block for an artifact', () => {
    const message = `Update tsconfig.json:\n\n${block('json', '{ "strict": true }')}\nThat is all.`;

    expect(runOnce(message).shown).toBe('Update tsconfig.json:\n\n<ART>\nThat is all.');
  });

  scenario.each([
    ['example code with no file', 'This is how loops look:\n\n' + block('js', 'for (;;) {}')],
    ['code shown without a name', 'Some code for you:\n\n' + block('ts', 'let n = 0;')],
    ['a scratch folder', 'Create tmp/play.js:\n\n' + block('js', 'console.info(2);')],
    ['an example folder', 'Create example/demo.ts:\n\n' + block('ts', 'void 0;')],
    ['a name with no extension', 'Create Procfile:\n\n' + block('', 'web: node index.js')],
    ['a parent-directory path', 'Write ../outside.ts:\n\n' + block('ts', 'y')],
    ['a backup name', 'Edit main.ts.orig:\n\n' + block('ts', 'y')],
    ['a placeholder name', 'Create demo2.ts:\n\n' + block('ts', 'y')],
    ['a block with no content', 'Create entry.ts:\n\n' + block('ts', '')],
    ['a path in the middle of a sentence', 'Open entry.ts and look:\n\n' + block('ts', 'y')],
  ])('leaves %s as an ordinary code block', (_label, message) => {
    const outcome = runOnce(message, true);

    expect(outcome.all).toHaveLength(0);
    expect(outcome.shown).toBe(message);
  });
});

group('shell blocks', () => {
  scenario.each([
    ['a chained one-liner', 'pnpm install && pnpm build'],
    ['package installs', 'yarn add react-query\nyarn dev'],
    ['version control', 'git checkout -b feature\ngit push -u origin feature'],
    ['containers', 'docker compose up -d\ndocker ps'],
    ['comments between commands', '# check the tree\nls\npwd\ntouch notes.txt'],
    ['prefixed commands', 'sudo systemctl restart nginx\nenv PORT=4000 node app.js\n./bin/setup'],
    ['relative scripts', '../tools/lint.sh\nnohup node worker.js'],
  ])('runs %s as a shell action', (_label, commands) => {
    const outcome = runOnce(`Next, in the terminal:\n\n${block('bash', commands)}`);

    expect(outcome.actions).toStrictEqual([{ type: 'shell', content: commands }]);
    expect(outcome.titles).toStrictEqual(['Shell Command']);
    expect(outcome.shown).toBe('Next, in the terminal:\n\n<ART>');
  });

  scenario.each(['sh', 'shell', 'zsh', 'powershell'])('treats a %s block as commands too', (language) => {
    const outcome = runOnce(block(language, 'node --version'));

    expect(outcome.actions).toStrictEqual([{ type: 'shell', content: 'node --version' }]);
    expect(outcome.artifacts[0]).toMatchObject({ title: 'Shell Command', type: 'shell' });
  });

  scenario.each([
    ['an interpreter line', '#!/usr/bin/env bash\nnpm test'],
    ['a function definition', 'deploy() {\n  rsync -a dist/ host:/srv\n}'],
    ['an assignment', 'TARGET=prod\necho $TARGET'],
    ['a loop', 'for f in *.log; do\n  rm "$f"\ndone'],
    ['a here-document', 'cat <<END > out.txt\nline\nEND'],
    ['a shell prompt sign', '$ pnpm dev'],
    ['sourcing a file', 'source .env\nnode app.js'],
  ])('shows a shell block containing %s as code', (_label, script) => {
    const message = `For reference:\n\n${block('bash', script)}`;
    const outcome = runOnce(message, true);

    expect(outcome.all).toHaveLength(0);
    expect(outcome.shown).toBe(message);
  });

  scenario('saves a script into the file that introduces it', () => {
    const outcome = runOnce(`bin/bootstrap.sh:\n${block('sh', '#!/bin/sh', 'pnpm install')}`);

    expect(outcome.actions).toStrictEqual([fileAction('bin/bootstrap.sh', '#!/bin/sh\npnpm install\n')]);
  });

  scenario('runs commands rather than writing them into a file named just above', () => {
    expect(runOnce(`Update package.json:\n${block('bash', 'pnpm add dayjs')}`).actions).toStrictEqual([
      { type: 'shell', content: 'pnpm add dayjs' },
    ]);
  });

  scenario('handles a reply mixing a file, commands and an illustration', () => {
    const message = [
      'Add the footer first:',
      '',
      'ui/Footer.tsx:',
      block('tsx', 'export const Footer = () => <footer>bottom</footer>;'),
      '',
      'Install the router:',
      '',
      block('bash', 'pnpm add wouter'),
      '',
      'An illustration of usage:',
      '',
      block('tsx', 'const page = <Footer />;'),
    ].join('\n');

    const outcome = runOnce(message);

    expect(outcome.titles).toStrictEqual(['Footer.tsx', 'Shell Command']);
    expect(outcome.actions.map((action) => action.type)).toStrictEqual(['file', 'shell']);
    expect(outcome.actions[0]).toMatchObject({ filePath: inProject('ui/Footer.tsx') });
  });
});

group('messages that also contain real artifacts', () => {
  const explicit = '<devrArtifact title="Kit"><devrAction type="file" filePath="kit.ts">k</devrAction></devrArtifact>';

  scenario('stop inferring from code blocks after the first real artifact', () => {
    const message = `lib/one.ts:\n${block('ts', 'one')}\n${explicit}\nlib/two.ts:\n${block('ts', 'two')}`;

    expect(runOnce(message).actions.map(describeAction)).toStrictEqual([inProject('lib/one.ts'), 'kit.ts']);
  });

  scenario('never infer from a code block inside an artifact', () => {
    const message = `<devrArtifact title="Kit">\nlib/inner.ts:\n${block('bash', 'pnpm i')}\n</devrArtifact>`;

    expect(runOnce(message).actions).toHaveLength(0);
  });

  scenario('stop inferring once a text tool call has produced an artifact', () => {
    const call = '<|tool_call_start|>write(path="kit.txt", content="k")<|tool_call_end|>';

    expect(runOnce(`${call}\n${block('bash', 'pnpm i')}`).actions).toStrictEqual([fileAction('kit.txt', 'k\n')]);
  });
});

group('streaming behaviour', () => {
  scenario('holds back a block that may become an action and streams one that cannot', () => {
    const parser = new Parser({ artifactElement: () => '<ART>' });

    let message = `Install:\n${TICKS}bash\npnpm ad`;

    expect(parser.parse('flow', message)).toBe('Install:\n');

    message += `d nanoid\n${TICKS}\nAfter that:\n${TICKS}ts\nlet x`;
    expect(parser.parse('flow', message)).toBe('<ART>\nAfter that:\n');

    message += ' = 1;\nlet y';
    expect(parser.parse('flow', message)).toBe(`${TICKS}ts\nlet x = 1;\nlet y`);
  });

  scenario('releases a held block verbatim when the reply ends inside it', () => {
    const parser = new Parser();
    const message = `lib/cut.ts:\n${TICKS}ts\nexport const cut = true;`;

    expect(parser.parse('cut', message)).toBe('lib/cut.ts:\n');
    expect(parser.parse('cut', message, true)).toBe(`${TICKS}ts\nexport const cut = true;`);
  });

  scenario('releases a half-written fence line when the reply ends', () => {
    const parser = new Parser();

    expect(parser.parse('half', 'Intro\n`')).toBe('Intro\n');
    expect(parser.parse('half', `Intro\n${TICKS}py`, true)).toBe(`${TICKS}py`);
  });

  scenario('opens the inferred artifact exactly once while the reply grows', () => {
    const openSpy = vi.fn<ArtifactCallback>();
    const parser = new Parser({ onEvent: observe({ artifactStarted: openSpy }) });
    const pieces = ['Here we go:\n\n', 'server.ts:\n\n', `${TICKS}ts\n`, 'const port = ', '8080;\n', TICKS];

    let grown = '';

    pieces.forEach((piece) => {
      grown += piece;
      parser.parse('grow', grown);
    });
    parser.parse('grow', grown, true);

    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy.mock.calls[0][0]).toMatchObject({ id: 'grow-0', title: 'server.ts' });
  });

  scenario('tracks messages independently and forgets them all on reset', () => {
    const closeSpy = vi.fn<ActionCallback>();
    const parser = new Parser({ onEvent: observe({ actionFinished: closeSpy }) });
    const complete = `lib/k.ts:\n${block('ts', 'export const k = 1;')}`;

    parser.parse('first', `lib/k.ts:\n${TICKS}ts\nexport const`);
    parser.parse('second', block('bash', 'pwd'));
    parser.parse('first', complete);
    expect(closeSpy).toHaveBeenCalledTimes(2);

    parser.reset();
    parser.parse('first', complete);
    expect(closeSpy).toHaveBeenCalledTimes(3);
  });

  const fragments = fc.oneof(
    fc.stringMatching(/^[a-z :`<\n]{0,10}$/),
    fc.constantFrom(
      'lib/main.ts:\n',
      'Create a new file called page.html:\n\n',
      'Then:\n',
      `${TICKS}sh\npnpm build\n${TICKS}\n`,
      `${TICKS}js\n// filename: util/z.js\nexport {};\n${TICKS}\n`,
      `${TICKS}ts\nlet q = 2;\n${TICKS}\n`,
      `${TICKS}\n`,
      `${TICKS}bash\n#!/bin/bash\nls\n`,
      '<devrArtifact title="S"><devrAction type="shell">pwd</devrAction></devrArtifact>',
      '<|tool_call_start|>write(path="q.txt", content="q")<|tool_call_end|>',
      '<tool_call>',
      '<devr-quick-actions><devr-quick-action type="message" message="go">Go</devr-quick-action></devr-quick-actions>',
    ),
  );

  scenario('gives identical text and callbacks however the reply is chunked', () => {
    fc.assert(
      fc.property(messageWithCuts(fragments), ({ input, cuts }) => {
        const oneShot = recordEvents();
        const chunked = recordEvents();
        const reference = new Parser({ onEvent: observe(oneShot.callbacks) }).parse('stream', input, true);
        const streamed = feed(new Parser({ onEvent: observe(chunked.callbacks) }), input, cuts, true, 'stream');

        expect(streamed).toBe(reference);
        expect(chunked.events).toStrictEqual(oneShot.events);
      }),
      { numRuns: 250 },
    );
  });
});
