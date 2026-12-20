import { act, renderHook } from '@testing-library/react';
import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useMessageParser } from './useMessageParser';

/*
 * The real workbench store needs `import.meta.hot.data`, which vitest lacks;
 * the hook only drives these members of it.
 */
const store = vi.hoisted(() => ({
  showWorkbench: { set: vi.fn() },
  addArtifact: vi.fn(),
  updateArtifact: vi.fn(),
  addAction: vi.fn(),
  runAction: vi.fn(),
}));

vi.mock('~/lib/stores/workspace/workbench', () => ({ workbenchStore: store }));

type Message = { id: string; role: string; content: string };

const say = (id: string, role: string, content: string): Message => ({ id, role, content });

function fileArtifact(artifactId: string, filePath: string, body = 'export const n = 1;') {
  return `<devrArtifact id="${artifactId}" title="Files" type="bundled"><devrAction type="file" filePath="${filePath}">${body}</devrAction></devrArtifact>`;
}

function shellArtifact(artifactId: string, command: string) {
  return `<devrArtifact id="${artifactId}" title="Setup"><devrAction type="shell">${command}</devrAction></devrArtifact>`;
}

const actionTypes = (spy: typeof store.addAction) =>
  spy.mock.calls.map(([data]) => (data as { action: { type: string } }).action.type);

function setup() {
  const hook = renderHook(() => useMessageParser());

  const parse = (messages: Message[], isLoading = false, allowCodeActions?: boolean) =>
    act(() => hook.result.current.parseMessages(messages, isLoading, allowCodeActions));

  const reset = () => act(() => hook.result.current.resetParsedMessages());

  return { hook, parse, reset, parsed: () => hook.result.current.parsedMessages };
}

beforeEach(() => {
  vi.clearAllMocks();

  // The parsers are module singletons; start every test from a clean slate.
  const { reset, hook } = setup();
  reset();
  hook.unmount();
});

describe('rendering text', () => {
  it('starts empty', () => {
    expect(setup().parsed()).toEqual({});
  });

  it('keys the output by message index and passes plain text through', () => {
    const { parse, parsed } = setup();
    parse([say('u1', 'user', 'Make a clock'), say('a1', 'assistant', 'Sure, here it is.')]);
    expect(parsed()).toEqual({ 0: 'Make a clock', 1: 'Sure, here it is.' });
  });

  it('ignores roles other than user and assistant', () => {
    const { parse, parsed } = setup();
    parse([say('s1', 'system', 'secret instructions'), say('a1', 'assistant', 'Hi')]);
    expect(parsed()).toEqual({ 1: 'Hi' });
  });

  it('appends only what is new as a reply streams in', () => {
    const { parse, parsed } = setup();
    parse([say('a1', 'assistant', 'Hel')], true);
    parse([say('a1', 'assistant', 'Hello')], true);
    parse([say('a1', 'assistant', 'Hello there')], false);
    expect(parsed()[0]).toBe('Hello there');
  });

  it('keeps the same state object when an update brings no new text', () => {
    const { parse, parsed } = setup();
    parse([say('a1', 'assistant', 'Stable')], true);

    const before = parsed();
    parse([say('a1', 'assistant', 'Stable')], false);
    expect(parsed()).toBe(before);
  });

  it('reads text from parts-based messages too', () => {
    const { hook, parsed } = setup();
    const message = { id: 'p1', role: 'assistant', parts: [{ type: 'text', text: 'From parts' }] };
    act(() => hook.result.current.parseMessages([message], false));
    expect(parsed()[0]).toBe('From parts');
  });

  it('property: a restored history renders every message, in order', () => {
    const { parse, reset, parsed } = setup();

    fc.assert(
      fc.property(fc.array(fc.stringMatching(/^[A-Za-z0-9 .,]{1,30}$/), { minLength: 1, maxLength: 10 }), (replies) => {
        const history = replies.flatMap((reply, n) => [
          say(`u${n}`, 'user', `ask ${n}`),
          say(`a${n}`, 'assistant', reply),
        ]);
        reset();
        parse(history);
        expect(Object.values(parsed())).toEqual(history.map((m) => m.content));
      }),
      { numRuns: 40 },
    );
  });
});

describe('driving the workbench', () => {
  it('opens the workbench and registers the artifact', () => {
    setup().parse([say('a1', 'assistant', fileArtifact('art-1', 'src/n.ts'))]);
    expect(store.showWorkbench.set).toHaveBeenCalledWith(true);
    expect(store.addArtifact).toHaveBeenCalledOnce();
    expect(store.addArtifact.mock.calls[0][0]).toMatchObject({ messageId: 'a1', title: 'Files' });
  });

  it('marks the artifact closed when its tag closes', () => {
    setup().parse([say('a1', 'assistant', fileArtifact('art-1', 'src/n.ts'))]);
    expect(store.updateArtifact).toHaveBeenCalledWith(expect.objectContaining({ messageId: 'a1' }), { closed: true });
  });

  it('adds a file action once and runs it when it closes', () => {
    setup().parse([say('a1', 'assistant', fileArtifact('art-1', 'src/n.ts'))]);
    expect(actionTypes(store.addAction)).toEqual(['file']);
    expect(store.runAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: expect.objectContaining({ type: 'file' }) }),
    );
  });

  it('adds a shell action only once it is complete, then runs it', () => {
    setup().parse([say('a1', 'assistant', shellArtifact('art-2', 'npm install'))]);
    expect(actionTypes(store.addAction)).toEqual(['shell']);
    expect(store.runAction).toHaveBeenCalledOnce();
  });

  it('streams partial file content to the runner while the action is open', () => {
    const { parse } = setup();
    const open = '<devrArtifact id="art-3" title="t"><devrAction type="file" filePath="a.ts">const a';
    parse([say('a1', 'assistant', open)], true);
    expect(store.runAction).toHaveBeenCalledWith(expect.anything(), true);
  });

  it('emits each artifact once per message, however often it is re-parsed', () => {
    const { parse } = setup();
    const message = say('a1', 'assistant', fileArtifact('art-1', 'a.ts'));
    parse([message]);
    parse([message]);
    expect(store.addArtifact).toHaveBeenCalledOnce();
  });

  it('with code actions turned off, strips artifact and action tags before parsing', () => {
    const { parse, parsed } = setup();
    const text = `Intro ${fileArtifact('art-1', 'a.ts')} middle <devrAction type="shell">ls</devrAction> end`;
    parse([say('a1', 'assistant', text)], false, false);
    expect(store.addArtifact).not.toHaveBeenCalled();
    expect(store.addAction).not.toHaveBeenCalled();
    expect(parsed()[0]).toBe('Intro  middle  end');
  });
});

describe('what a person types', () => {
  it('never turns a pasted block of shell commands into an action', () => {
    const { parse, parsed } = setup();
    const pasted = 'Can you run these?\n\n```bash\nrm -rf dist\nnpm ci\nnpm run build\n```\n';
    parse([say('u1', 'user', pasted)]);
    expect(store.addAction).not.toHaveBeenCalled();
    expect(store.runAction).not.toHaveBeenCalled();
    expect(parsed()[0]).toContain('npm run build');
  });

  it('never turns a typed code block naming a file into an action', () => {
    const { parse } = setup();
    parse([say('u1', 'user', 'Put this in src/main.ts:\n\n```ts\n// src/main.ts\nconsole.log(1);\n```')]);
    expect(store.addAction).not.toHaveBeenCalled();
  });

  it('still honours explicit build tags in a user message, as imports send them', () => {
    setup().parse([say('u1', 'user', fileArtifact('import-1', 'README.md', '# hi'))]);
    expect(store.addArtifact).toHaveBeenCalledOnce();
    expect(actionTypes(store.addAction)).toEqual(['file']);
  });
});

describe('resetParsedMessages', () => {
  it('clears everything rendered for the chat being left', () => {
    const { parse, reset, parsed } = setup();
    parse([say('a1', 'assistant', 'old chat')]);
    reset();
    expect(parsed()).toEqual({});
  });

  it('lets the same history replay its artifacts into a fresh workbench', () => {
    const { parse, reset } = setup();
    const message = say('a1', 'assistant', fileArtifact('art-1', 'a.ts'));
    parse([message]);
    reset();
    parse([message]);
    expect(store.addArtifact).toHaveBeenCalledTimes(2);
  });

  it('also resets the user-message parser', () => {
    const { parse, reset } = setup();
    const message = say('u1', 'user', fileArtifact('import-1', 'a.md'));
    parse([message]);
    reset();
    parse([message]);
    expect(store.addArtifact).toHaveBeenCalledTimes(2);
  });

  it('keeps a stable identity across renders', () => {
    const { hook } = setup();
    const first = hook.result.current;
    hook.rerender();
    expect(hook.result.current.resetParsedMessages).toBe(first.resetParsedMessages);
    expect(hook.result.current.parseMessages).toBe(first.parseMessages);
  });
});

it('keeps streaming cursors independent across mounted transcripts with the same message ID', () => {
  const first = setup();
  const second = setup();
  first.parse([say('1', 'assistant', 'Hello')], true);
  second.parse([say('1', 'assistant', 'World')]);
  second.reset();
  first.parse([say('1', 'assistant', 'Hello again')]);
  expect(first.parsed()[0]).toBe('Hello again');
  expect(second.parsed()).toEqual({});
});
