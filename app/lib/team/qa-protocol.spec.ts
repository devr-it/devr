import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  QA_REPLY,
  QaChannel,
  QaCommandError,
  QaPageChangedError,
  QaTimeoutError,
  isHarnessError,
  qaMessage,
  validateQaArgs,
  withStudioOrigin,
  withTimeout,
} from './qa-protocol';

afterEach(() => {
  vi.useRealTimers();
});

describe('QA command validation', () => {
  it('accepts plain-value arguments only', () => {
    expect(validateQaArgs(undefined)).toEqual({});
    expect(validateQaArgs({ name: 'Save', near: 'Row', soft: true, timeoutMs: 3000 })).toEqual({
      name: 'Save',
      near: 'Row',
      soft: true,
      timeoutMs: 3000,
    });
    expect(validateQaArgs({ code: () => 1 })).toBeNull();
    expect(validateQaArgs({ nested: { a: 1 } })).toBeNull();
    expect(validateQaArgs(['a'])).toBeNull();
    expect(validateQaArgs({ long: 'x'.repeat(501) })).toBeNull();
    expect(validateQaArgs({ n: Number.NaN })).toBeNull();
    expect(validateQaArgs({ 'bad-key': 1 })).toBeNull();
    expect(
      validateQaArgs(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${'abcdefghi'[i]}`, 1]))),
    ).toBeNull();
  });

  it('builds only known commands with safe ids', () => {
    expect(qaMessage('a-1', 'click', { name: 'Save' })).toEqual({
      type: 'DEVR_QA',
      id: 'a-1',
      cmd: 'click',
      args: { name: 'Save' },
    });
    expect(() => qaMessage('a-1', 'eval' as never, {})).toThrow();
    expect(() => qaMessage('a 1', 'ping', {})).toThrow();
    expect(() => qaMessage('a-1', 'ping', { x: {} })).toThrow();
  });

  it('fills the Studio origin into the preview script', () => {
    const script = "var STUDIO_ORIGIN = '%%DEVR_STUDIO_ORIGIN%%';";
    expect(withStudioOrigin(script, 'https://studio.example')).toBe('var STUDIO_ORIGIN = "https://studio.example";');
  });
});

describe('QA channel', () => {
  it('matches replies to commands by id', async () => {
    const sent: { id: string }[] = [];
    const channel = new QaChannel((message) => sent.push(message), 't');
    const first = channel.send('ping');
    const second = channel.send('snapshot');

    expect(channel.receive({ type: QA_REPLY, id: sent[1].id, ok: true, data: { blank: false } })).toBe(true);
    expect(channel.receive({ type: QA_REPLY, id: sent[0].id, ok: true, data: { path: '/' } })).toBe(true);

    await expect(first).resolves.toEqual({ path: '/' });
    await expect(second).resolves.toEqual({ blank: false });
    expect(channel.pendingCount).toBe(0);
  });

  it('ignores malformed and unknown replies', () => {
    const channel = new QaChannel(() => undefined, 't');
    void channel.send('ping').catch(() => undefined);

    expect(channel.receive({ type: 'OTHER', id: 't-1', ok: true })).toBe(false);
    expect(channel.receive({ type: QA_REPLY, id: 'nope', ok: true })).toBe(false);
    expect(channel.receive('string')).toBe(false);
    expect(channel.pendingCount).toBe(1);
    channel.close();
  });

  it('rejects with the app’s error message', async () => {
    const sent: { id: string }[] = [];
    const channel = new QaChannel((message) => sent.push(message), 't');
    const pending = channel.send('click', { name: 'Save' });
    channel.receive({ type: QA_REPLY, id: sent[0].id, ok: false, error: 'NOT_FOUND: no button named "Save"' });

    await expect(pending).rejects.toThrow(/NOT_FOUND/);
  });

  it('times out a command that gets no reply', async () => {
    vi.useFakeTimers();

    const channel = new QaChannel(() => undefined, 't');
    const pending = channel.send('findText', { text: 'x' }, 1000);
    const assertion = expect(pending).rejects.toBeInstanceOf(QaTimeoutError);
    await vi.advanceTimersByTimeAsync(1001);
    await assertion;
    expect(channel.pendingCount).toBe(0);
  });

  it('rejects everything pending when closed, and refuses new commands', async () => {
    const channel = new QaChannel(() => undefined, 't');
    const pending = channel.send('ping');
    channel.close();

    await expect(pending).rejects.toBeInstanceOf(QaCommandError);
    await expect(channel.send('ping')).rejects.toBeInstanceOf(QaCommandError);
  });

  it('time-boxes any promise', async () => {
    vi.useFakeTimers();

    const never = new Promise(() => undefined);
    const boxed = withTimeout(never, 500, 'step');
    const assertion = expect(boxed).rejects.toThrow(/step/);
    await vi.advanceTimersByTimeAsync(501);
    await assertion;
    await expect(withTimeout(Promise.resolve(3), 500, 'x')).resolves.toBe(3);
  });
  it('rejects what the previous page was asked as soon as a new page is ready', async () => {
    const channel = new QaChannel(() => undefined, 't');
    const pending = channel.send('click', { name: 'Save' }, 10_000);

    channel.pageChanged();

    await expect(pending).rejects.toBeInstanceOf(QaPageChangedError);
    expect(channel.pendingCount).toBe(0);
  });

  it("tells the tester's own trouble apart from the app's", () => {
    expect(isHarnessError(new QaTimeoutError('Reload the page', 15_000))).toBe(true);
    expect(isHarnessError(new QaPageChangedError('ping'))).toBe(true);
    expect(isHarnessError(new QaCommandError('TIMEOUT: click took too long'))).toBe(true);
    expect(isHarnessError(new QaCommandError('The check was stopped'))).toBe(true);
    expect(isHarnessError(new QaCommandError('NOT_FOUND: no button named "Save"'))).toBe(false);
    expect(isHarnessError(new Error('boom'))).toBe(false);
  });
});
