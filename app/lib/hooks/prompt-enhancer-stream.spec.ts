import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  failedResponseMessage,
  failureToast,
  RATE_LIMIT_STREAM_MARKER,
  RATE_LIMITED_MESSAGE,
  readStreamedText,
} from './prompt-enhancer-stream';

describe('readStreamedText', () => {
  it('shows ordinary text as is', () => {
    expect(readStreamedText('Build a todo app')).toEqual({ rateLimited: false, visible: 'Build a todo app' });
  });

  it('holds back a tail that may become the marker', () => {
    expect(readStreamedText(`text${RATE_LIMIT_STREAM_MARKER.slice(0, 6)}`)).toEqual({
      rateLimited: false,
      visible: 'text',
    });
  });

  it('reports the marker however it was split', () => {
    fc.assert(
      fc.property(fc.string(), fc.integer({ min: 1, max: RATE_LIMIT_STREAM_MARKER.length }), (before, cut) => {
        const head = `${before}${RATE_LIMIT_STREAM_MARKER.slice(0, cut)}`;
        const partial = readStreamedText(head);

        if (cut < RATE_LIMIT_STREAM_MARKER.length) {
          expect(partial.rateLimited).toBe(false);
          expect(partial.visible.length).toBeLessThanOrEqual(before.length);
        }

        expect(readStreamedText(before + RATE_LIMIT_STREAM_MARKER).rateLimited).toBe(true);
      }),
    );
  });

  it('never shows marker characters', () => {
    fc.assert(
      fc.property(fc.string(), fc.integer({ min: 0, max: RATE_LIMIT_STREAM_MARKER.length - 1 }), (text, cut) => {
        const { visible } = readStreamedText(text.replaceAll('\u0000', '') + RATE_LIMIT_STREAM_MARKER.slice(0, cut));
        expect(visible).not.toContain('\u0000');
      }),
    );
  });
});

describe('failure messages', () => {
  it('words rate limits the same however they arrive', () => {
    expect(failureToast(429, 'whatever')).toBe(RATE_LIMITED_MESSAGE);
    expect(failureToast(500, 'Too Many Requests from provider')).toBe(RATE_LIMITED_MESSAGE);
    expect(failureToast(500, 'boom')).toBe('Unable to enhance prompt: boom');
  });

  it('reads the JSON message or names the status', async () => {
    expect(await failedResponseMessage(Response.json({ message: 'No key' }, { status: 401 }))).toBe('No key');
    expect(await failedResponseMessage(Response.json({ error: 'x' }, { status: 503 }))).toBe(
      'Prompt enhancement failed (HTTP 503)',
    );
    expect(await failedResponseMessage(new Response('oops', { status: 502 }))).toBe(
      'Prompt enhancement failed (HTTP 502)',
    );
  });
});
