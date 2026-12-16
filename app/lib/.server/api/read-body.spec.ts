import * as fc from 'fast-check';
import { it, expect, describe } from 'vitest';
import * as errs from './errors';
import * as bodies from './read-body';

const URL_UNDER_TEST = 'https://devr.test/api/body-probe';
const enc = new TextEncoder();
const bytesOf = (text: string) => enc.encode(text);

function textRequest(payload: string, headers?: Record<string, string>) {
  return new Request(URL_UNDER_TEST, { method: 'PUT', body: payload, headers });
}

interface FeedOptions {
  finish?: boolean;
  cancelled?: () => void;
  signal?: AbortController['signal'];
}

/** A request whose body is fed piece by piece from a ReadableStream (left open unless `finish`). */
function fedRequest(pieces: Uint8Array[], { finish = true, cancelled, signal }: FeedOptions = {}) {
  const source = new ReadableStream<Uint8Array>({
    start(ctrl) {
      pieces.forEach((piece) => ctrl.enqueue(piece));

      if (finish) {
        ctrl.close();
      }
    },
    cancel: () => cancelled?.(),
  });

  const init = { method: 'PUT', body: source, duplex: 'half', signal } as RequestInit;

  return new Request(URL_UNDER_TEST, init);
}

/** Splits a byte array at arbitrary positions, possibly through a multi-byte character. */
function splitAt(all: Uint8Array, positions: number[]) {
  const sorted = Array.from(new Set(positions.map((n) => n % (all.length + 1)))).sort((x, y) => x - y);
  const pieces: Uint8Array[] = [];

  let from = 0;

  for (const to of sorted.concat(all.length)) {
    pieces.push(all.subarray(from, to));
    from = to;
  }

  return pieces;
}

async function rejection(pending: Promise<unknown>): Promise<unknown> {
  try {
    await pending;
  } catch (thrown) {
    return thrown;
  }

  throw new Error('expected the read to fail');
}

describe('readBodyText under a byte budget', () => {
  it('resolves to the text of a body inside the budget', async () => {
    expect(await bodies.readBodyText(textRequest('{"ping":1}'), { maxBytes: 32 })).toBe('{"ping":1}');
  });

  it('yields an empty string when there is no body at all', async () => {
    expect(await bodies.readBodyText(new Request(URL_UNDER_TEST), { maxBytes: 1 })).toBe('');
  });

  it('uses a sensible default budget when none is given', async () => {
    expect(await bodies.readBodyText(textRequest('no options passed'))).toBe('no options passed');
  });

  it('allows exactly maxBytes and rejects maxBytes + 1', async () => {
    const limit = 64;

    expect(await bodies.readBodyText(textRequest('q'.repeat(limit)), { maxBytes: limit })).toHaveLength(limit);
    expect(
      await rejection(bodies.readBodyText(textRequest('q'.repeat(limit + 1)), { maxBytes: limit })),
    ).toBeInstanceOf(errs.PayloadTooLargeError);
  });

  it('counts encoded bytes rather than UTF-16 units', async () => {
    const emoji = '\u{1F9EA}';
    const over = emoji.repeat(300);
    const under = emoji.repeat(250);

    expect(over.length).toBeLessThan(1000);
    expect(bytesOf(over).byteLength).toBeGreaterThan(1000);
    expect(await rejection(bodies.readBodyText(textRequest(over), { maxBytes: 1000 }))).toBeInstanceOf(
      errs.PayloadTooLargeError,
    );
    expect(await bodies.readBodyText(textRequest(under), { maxBytes: 1000 })).toBe(under);
  });

  it('rebuilds the exact text however the stream is chunked', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ unit: 'grapheme', maxLength: 30 }),
        fc.array(fc.nat(), { maxLength: 5 }),
        async (s, cuts) => {
          const raw = bytesOf(s);
          const got = await bodies.readBodyText(fedRequest(splitAt(raw, cuts)), { maxBytes: raw.byteLength });

          expect(got).toBe(s);
        },
      ),
    );
  });

  it('decodes a character whose bytes arrive in separate chunks', async () => {
    const raw = bytesOf('aé€');
    const pieces = [raw.subarray(0, 2), raw.subarray(2, 4), raw.subarray(4)];

    expect(await bodies.readBodyText(fedRequest(pieces), { maxBytes: 16 })).toBe('aé€');
  });

  it('refuses before reading when the declared length is already too big', async () => {
    const req = textRequest('small', { 'content-length': '9000' });
    const thrown = await rejection(bodies.readBodyText(req, { maxBytes: 4096 }));

    expect(thrown).toBeInstanceOf(errs.PayloadTooLargeError);
    expect(String((thrown as Error).message)).toMatch(/4 KB/);
    expect(req.bodyUsed).toBe(false);
  });

  it('does not trust a declared length that is smaller than the real body', async () => {
    const req = textRequest('w'.repeat(3000), { 'content-length': '5' });

    expect(await rejection(bodies.readBodyText(req, { maxBytes: 512 }))).toBeInstanceOf(errs.PayloadTooLargeError);
  });

  it('ignores a declared length that is not numeric', async () => {
    const req = textRequest('ok', { 'content-length': 'many' });

    expect(await bodies.readBodyText(req, { maxBytes: 4 })).toBe('ok');
  });

  it('cancels the upstream stream once the budget is exceeded', async () => {
    let cancels = 0;

    const pieces = Array.from({ length: 6 }, () => new Uint8Array(300));
    const req = fedRequest(pieces, { finish: false, cancelled: () => (cancels += 1) });

    expect(await rejection(bodies.readBodyText(req, { maxBytes: 700 }))).toBeInstanceOf(errs.PayloadTooLargeError);
    expect(cancels).toBeGreaterThanOrEqual(1);
  });
});

describe('readBodyText deadlines and cancellation', () => {
  it('raises a 408 when the stream stalls before finishing', async () => {
    const req = fedRequest([bytesOf('{"partial":')], { finish: false });
    const thrown = await rejection(bodies.readBodyText(req, { maxBytes: 256, timeoutMs: 20 }));

    expect(thrown).toBeInstanceOf(errs.RequestTimeoutError);
    expect((thrown as errs.RequestTimeoutError).status).toBe(408);
  });

  it('cancels the stalled stream when the deadline fires', async () => {
    let wasCancelled = false;

    const req = fedRequest([bytesOf('[')], {
      finish: false,
      cancelled: () => {
        wasCancelled = true;
      },
    });

    expect(await rejection(bodies.readBodyText(req, { maxBytes: 256, timeoutMs: 15 }))).toBeInstanceOf(
      errs.RequestTimeoutError,
    );
    expect(wasCancelled).toBe(true);
  });

  it('raises a 499 when the client aborts mid-read', async () => {
    const ctl = new AbortController();
    const req = fedRequest([bytesOf('first')], { finish: false, signal: ctl.signal });
    const pending = bodies.readBodyText(req, { maxBytes: 256, timeoutMs: 5000 });

    ctl.abort();

    const thrown = await rejection(pending);
    expect(thrown).toBeInstanceOf(errs.RequestAbortedError);
    expect((thrown as errs.RequestAbortedError).status).toBe(499);
  });

  it('raises a 499 when the abort happened before reading began', async () => {
    const ctl = new AbortController();
    ctl.abort();

    const req = fedRequest([bytesOf('y')], { finish: false, signal: ctl.signal });

    expect(await rejection(bodies.readBodyText(req, { maxBytes: 256 }))).toBeInstanceOf(errs.RequestAbortedError);
  });

  it('prefers the timeout when the deadline passes before any abort', async () => {
    const ctl = new AbortController();
    const req = fedRequest([], { finish: false, signal: ctl.signal });
    const thrown = await rejection(bodies.readBodyText(req, { maxBytes: 8, timeoutMs: 10 }));

    ctl.abort();
    expect(thrown).toBeInstanceOf(errs.RequestTimeoutError);
  });
});

describe('readJsonBody parsing', () => {
  it('parses any JSON value back to an equal value', async () => {
    await fc.assert(
      fc.asyncProperty(fc.jsonValue(), async (value) => {
        const serialized = JSON.stringify(value);
        const budget = bytesOf(serialized).byteLength;

        expect(await bodies.readJsonBody(textRequest(serialized), { maxBytes: budget })).toEqual(
          JSON.parse(serialized),
        );
      }),
      { numRuns: 40 },
    );
  });

  it.each([[''], [' '], ['\r\n  \t']])('rejects the whitespace-only body %j as a 400', async (blank) => {
    const thrown = await rejection(bodies.readJsonBody(textRequest(blank), { maxBytes: 32 }));

    expect(thrown).toBeInstanceOf(errs.ValidationError);
    expect((thrown as errs.ValidationError).status).toBe(400);
    expect((thrown as Error).message).toMatch(/JSON object/);
  });

  it.each([['{"k": '], ['hello there'], ["{'single':1}"], ['{"a":1,}']])(
    'rejects unparseable input %j as a final 400 with one issue',
    async (broken) => {
      const thrown = (await rejection(
        bodies.readJsonBody(textRequest(broken), { maxBytes: 32 }),
      )) as errs.ValidationError;

      expect(thrown).toBeInstanceOf(errs.ValidationError);
      expect([thrown.status, thrown.isRetryable, thrown.issues.length]).toEqual([400, false, 1]);
      expect(thrown.message).toMatch(/valid JSON/);
    },
  );

  it('checks the byte budget before trying to parse', async () => {
    const oversized = JSON.stringify({ blob: 'b'.repeat(300) });

    expect(await rejection(bodies.readJsonBody(textRequest(oversized), { maxBytes: 64 }))).toBeInstanceOf(
      errs.PayloadTooLargeError,
    );
  });
});
