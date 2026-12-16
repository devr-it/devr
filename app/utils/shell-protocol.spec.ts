import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CommandCapture,
  ShellTranscript,
  TypedLine,
  cleanTerminalOutput,
  commandExitStatus,
  containsMarker,
  markersIn,
  stripControlSequences,
  takeExpoUrl,
  typedCommandExitStatus,
} from './shell-protocol';

const mark = (body: string) => `\x1b]654;${body}\x07`;

describe('markersIn', () => {
  it('lists markers with names, values and positions', () => {
    const text = `a${mark('prompt')}b${mark('exit=0:3')}`;

    expect(markersIn(text)).toEqual([
      { name: 'prompt', value: undefined, start: 1, end: 1 + mark('prompt').length },
      { name: 'exit', value: '0:3', start: 2 + mark('prompt').length, end: text.length },
    ]);
  });

  it('ignores incomplete markers and other OSC sequences', () => {
    expect(markersIn(`\x1b]0;title\x07\x1b]654;prom`)).toEqual([]);
    expect(containsMarker(`x${mark('interactive')}`, 'interactive')).toBe(true);
    expect(containsMarker(`x${mark('prompt')}`, 'interactive')).toBe(false);
  });

  it('does not let an unterminated marker swallow a later one', () => {
    const text = `\x1b]654;junk \x1b[0m ${mark('prompt')}`;
    expect(markersIn(text).map((marker) => marker.name)).toEqual(['prompt']);
  });
});

describe('exit status', () => {
  it('reads the field after the colon for the command runner', () => {
    expect(commandExitStatus('0:130')).toBe(130);
    expect(commandExitStatus('1:0')).toBe(0);
    expect(commandExitStatus('7')).toBe(7);
    expect(commandExitStatus(undefined)).toBe(0);
  });

  it('reads the field before the colon for typed commands', () => {
    expect(typedCommandExitStatus('2:0')).toBe(2);
    expect(typedCommandExitStatus('-1')).toBe(-1);
    expect(typedCommandExitStatus('')).toBe(0);
  });
});

describe('ShellTranscript', () => {
  it('returns the text up to the marker and keeps the rest for the next wait', async () => {
    const transcript = new ShellTranscript();
    transcript.push(`out\n${mark('exit=0:4')}${mark('prompt')}`);

    await expect(transcript.until('exit')).resolves.toEqual({ output: `out\n${mark('exit=0:4')}`, exitCode: 4 });
    await expect(transcript.until('prompt')).resolves.toEqual({ output: mark('prompt'), exitCode: 0 });
  });

  it('waits for output that has not arrived yet', async () => {
    const transcript = new ShellTranscript();
    const waiting = transcript.until('prompt');

    transcript.push('typing...');
    transcript.push(mark('prompt'));

    await expect(waiting).resolves.toEqual({ output: `typing...${mark('prompt')}`, exitCode: 0 });
  });

  it('serves waits in the order they were asked for', async () => {
    const transcript = new ShellTranscript();
    const first = transcript.until('prompt');
    const second = transcript.until('prompt');

    transcript.push(`a${mark('prompt')}b${mark('prompt')}`);

    await expect(first).resolves.toMatchObject({ output: `a${mark('prompt')}` });
    await expect(second).resolves.toMatchObject({ output: `b${mark('prompt')}` });
  });

  it('remembers the last exit status seen before the awaited marker', async () => {
    const transcript = new ShellTranscript();
    transcript.push(`${mark('exit=0:2')}${mark('prompt')}`);

    await expect(transcript.until('prompt')).resolves.toMatchObject({ exitCode: 2 });
  });

  it('hands what is left to pending waits when the output ends', async () => {
    const transcript = new ShellTranscript();
    const waiting = transcript.until('exit');

    transcript.push('partial');
    transcript.close();
    transcript.push('ignored');

    await expect(waiting).resolves.toEqual({ output: 'partial', exitCode: 0 });
    expect(transcript.closed).toBe(true);
  });

  it('drops the oldest output of a very long command but still finds its exit', async () => {
    const transcript = new ShellTranscript();
    const waiting = transcript.until('exit');

    for (let index = 0; index < 100; index++) {
      transcript.push('x'.repeat(10_000));
    }

    transcript.push(mark('exit=0:9'));

    const { output, exitCode } = await waiting;
    expect(exitCode).toBe(9);
    expect(output.length).toBeLessThan(600_000);
    expect(output.endsWith(mark('exit=0:9'))).toBe(true);
  });

  it('finds markers however the output is split into chunks', async () => {
    const stream = `log line\n\x1b[32mgreen\x1b[0m\n${mark('start')}${mark('exit=0:5')}${mark('prompt')}`;

    await fc.assert(
      fc.asyncProperty(fc.array(fc.integer({ min: 1, max: 9 }), { minLength: 1, maxLength: 20 }), async (sizes) => {
        const transcript = new ShellTranscript();
        const exit = transcript.until('exit');
        const prompt = transcript.until('prompt');

        for (let index = 0, offset = 0; offset < stream.length; index++) {
          const next = offset + sizes[index % sizes.length];
          transcript.push(stream.slice(offset, next));
          offset = next;
        }

        await expect(exit).resolves.toMatchObject({ exitCode: 5 });
        await expect(prompt).resolves.toEqual({ output: mark('prompt'), exitCode: 0 });
      }),
      { numRuns: 60 },
    );
  });
});

describe('TypedLine', () => {
  it('reports submitted lines and applies line editing keys', () => {
    const line = new TypedLine();

    expect(line.feed('npm i')).toEqual([]);
    expect(line.feed('x\x7f\r')).toEqual(['npm i']);
    expect(line.feed('   \r')).toEqual([]);
    expect(line.feed('rm -rf\x15ls\r')).toEqual(['ls']);
    expect(line.feed('oops\x03pwd\rwhoami\n')).toEqual(['pwd', 'whoami']);
  });

  it('ignores arrow keys and other escape sequences', () => {
    const line = new TypedLine();
    expect(line.feed('git\x1b[A status\x1b[D\r')).toEqual(['git status']);
  });
});

describe('CommandCapture', () => {
  it('collects output until the exit marker of the submitted command', () => {
    const capture = new CommandCapture();

    expect(capture.push('before')).toBeUndefined();
    capture.begin('npm test');
    expect(capture.running).toBe(true);
    expect(capture.push('ok\n\x1b]654;exit=')).toBeUndefined();
    expect(capture.push('3:0\x07')).toEqual({ command: 'npm test', output: `ok\n${mark('exit=3:0')}`, exitCode: 3 });
    expect(capture.running).toBe(false);
  });

  it('keeps only the tail of very long output', () => {
    const capture = new CommandCapture();
    capture.begin('yes');
    capture.push('y'.repeat(120_000));

    const finished = capture.push(mark('exit=0'));
    expect(finished?.output.length).toBeLessThanOrEqual(80_000 + mark('exit=0').length);
  });
});

describe('takeExpoUrl', () => {
  it('takes a finished URL and returns the text after it', () => {
    expect(takeExpoUrl('Metro waiting on exp://192.168.1.4:8081\n> Press a')).toEqual({
      url: 'exp://192.168.1.4:8081',
      rest: '\n> Press a',
    });
  });

  it('strips escape codes glued to the URL', () => {
    expect(takeExpoUrl('\x1b[4mexp://10.0.0.2:8081\x1b[24m\n')?.url).toBe('exp://10.0.0.2:8081');
  });

  it('waits until the URL has fully arrived', () => {
    expect(takeExpoUrl('waiting on exp://192.168')).toBeUndefined();
    expect(takeExpoUrl('nothing here\n')).toBeUndefined();
  });
});

describe('stripControlSequences', () => {
  it('removes colours, cursor moves, titles and markers', () => {
    expect(stripControlSequences('\x1b[1;31mred\x1b[0m \x1b[2K\x1b[?25lx\x1b]0;title\x07y\x1b(Bz')).toBe('red xyz');
  });
});

describe('cleanTerminalOutput', () => {
  it('leaves plain readable lines', () => {
    const raw = `\x1b[36m~/project\x1b[0m $ npm run build\r\n\r\n  \x1b[31mError:\x1b[0m   failed\r\n${mark('exit=0:1')}`;
    expect(cleanTerminalOutput(raw)).toBe('~/project $ npm run build\nError: failed');
  });

  it('turns progress carriage returns into separate lines', () => {
    expect(cleanTerminalOutput('10%\r50%\r100%\n')).toBe('10%\n50%\n100%');
  });

  it('removes stray control characters and markers that lost their escape', () => {
    expect(cleanTerminalOutput('a\x00b\x07\n]654;prompt\x07c')).toBe('ab\nc');
  });

  it('keeps paths, comparisons and stack frames as they were printed', () => {
    const raw = 'at foo (/app/src/a.ts:1:2)\nif a > b then error: x';
    expect(cleanTerminalOutput(raw)).toBe(raw);
  });

  it('never leaves escape characters behind', () => {
    fc.assert(
      fc.property(
        fc.string({ unit: fc.constantFrom('\x1b', '[', ']', '6', '5', '4', ';', 'm', 'a', '\x07', '\r', '\n', ' ') }),
        (raw) => {
          const clean = cleanTerminalOutput(raw);
          expect(clean).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f]/);
          expect(clean).not.toMatch(/\n\n/);
        },
      ),
    );
  });
});
