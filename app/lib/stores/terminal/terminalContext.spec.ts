import { beforeEach, describe, expect, it } from 'vitest';
import {
  addTerminalContext,
  clearTerminalContext,
  recordTerminalCommand,
  redactTerminalSecrets,
  removeTerminalContext,
  terminalCommandHistory,
  terminalContextAttachments,
  truncateTerminalContext,
} from './terminalContext';

beforeEach(() => {
  clearTerminalContext();
  terminalCommandHistory.set([]);
});

describe('redactTerminalSecrets', () => {
  it.each([
    ['API_KEY=abc123 next', 'API_KEY=[REDACTED] next'],
    ['password: "hunter 2"', 'password: [REDACTED]'],
    ["auth_token='x y'", 'auth_token=[REDACTED]'],
    ['Authorization: Bearer abc.def_ghi', 'Authorization: [REDACTED] [REDACTED]'],
    ['curl -H "x: Bearer zzz"', 'curl -H "x: Bearer [REDACTED]"'],
    ['DATABASE_URL=file:local.db', 'DATABASE_URL=[REDACTED]'],
    ['connect postgres://me:pw@db:5432/x', 'connect postgres://me:[REDACTED]@db:5432/x'],
    ['found sk-abcdefghijklmnop here', 'found [REDACTED] here'],
    ['ghp_abcdefghijklmnopqrstuvwxyz', '[REDACTED]'],
  ])('masks %s', (input, expected) => {
    expect(redactTerminalSecrets(input)).toBe(expected);
  });

  it('leaves ordinary output alone', () => {
    expect(redactTerminalSecrets('npm run dev\nready in 300ms')).toBe('npm run dev\nready in 300ms');
  });
});

describe('truncateTerminalContext', () => {
  it('returns short text unchanged', () => {
    expect(truncateTerminalContext('hello')).toBe('hello');
  });

  it('keeps the head and tail of long text and reports the gap', () => {
    const long = 'a'.repeat(20_000) + 'b'.repeat(10_000);
    const result = truncateTerminalContext(long);

    expect(result.startsWith('a'.repeat(100))).toBe(true);
    expect(result.endsWith('b'.repeat(100))).toBe(true);
    expect(result).toContain((6000).toLocaleString());
    expect(result.length).toBeLessThan(long.length);
  });
});

describe('attachments', () => {
  it('adds a scrubbed attachment with line and token counts', () => {
    addTerminalContext({ terminalName: 'Terminal 1', kind: 'selection', text: 'TOKEN=abc\nline two' });

    const [item] = terminalContextAttachments.get();
    expect(item.text).toBe('TOKEN=[REDACTED]\nline two');
    expect(item.lineCount).toBe(2);
    expect(item.tokenEstimate).toBe(Math.ceil(item.text.length / 4));
  });

  it('ignores blank text unless a command explains it', () => {
    addTerminalContext({ terminalName: 't', kind: 'selection', text: '   ' });
    expect(terminalContextAttachments.get()).toHaveLength(0);

    addTerminalContext({ terminalName: 't', kind: 'command', text: '', command: 'ls SECRET=x', exitCode: 1 });

    const [item] = terminalContextAttachments.get();
    expect(item.text).toBe('[no terminal output captured]');
    expect(item.command).toBe('ls SECRET=[REDACTED]');
    expect(item.exitCode).toBe(1);
  });

  it('removes one attachment or clears all', () => {
    addTerminalContext({ terminalName: 't', kind: 'selection', text: 'one' });
    addTerminalContext({ terminalName: 't', kind: 'selection', text: 'two' });

    removeTerminalContext(terminalContextAttachments.get()[0].id);
    expect(terminalContextAttachments.get().map((a) => a.text)).toEqual(['two']);

    clearTerminalContext();
    expect(terminalContextAttachments.get()).toEqual([]);
  });
});

describe('recordTerminalCommand', () => {
  it('stores newest first, scrubbed, and keeps only twenty', () => {
    for (let i = 0; i < 25; i++) {
      recordTerminalCommand({ terminalName: 't', command: `run ${i} KEY=v`, output: `out ${i}`, exitCode: 0 });
    }

    const history = terminalCommandHistory.get();
    expect(history).toHaveLength(20);
    expect(history[0].command).toBe('run 24 KEY=[REDACTED]');
    expect(history[19].output).toBe('out 5');
    expect(typeof history[0].createdAt).toBe('number');
  });
});

it('scrubs terminal labels before they reach either store', () => {
  const terminalName = 'run API_KEY=private';
  addTerminalContext({ terminalName, kind: 'selection', text: 'ready' });
  recordTerminalCommand({ terminalName, command: 'run', exitCode: 0, output: 'ready' });
  expect(terminalContextAttachments.get().at(-1)?.terminalName).toBe('run API_KEY=[REDACTED]');
  expect(terminalCommandHistory.get()[0].terminalName).toBe('run API_KEY=[REDACTED]');
});
