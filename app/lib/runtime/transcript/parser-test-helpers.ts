import fc from 'fast-check';
import type { ActionCallback, ArtifactCallback, DecoderEvent } from './markup-decoder';

export type ParserCallbacks = Partial<
  Record<'artifactStarted' | 'artifactFinished', ArtifactCallback> &
    Record<'actionStarted' | 'fileProgress' | 'actionFinished', ActionCallback>
>;

// Test probes can subscribe to a single transition without affecting the decoder API.
export function observe(callbacks: ParserCallbacks = {}) {
  return (event: DecoderEvent) => {
    if (event.kind === 'artifact') {
      const notify = event.phase === 'open' ? callbacks.artifactStarted : callbacks.artifactFinished;
      notify?.(event.data);

      return;
    }

    const notify = { open: callbacks.actionStarted, stream: callbacks.fileProgress, close: callbacks.actionFinished };
    notify[event.phase]?.(event.data);
  };
}

/*
 * Test support for the streaming parsers: records every callback in order and
 * feeds a message to a parser the way the chat does, as a growing string.
 */

export type ParserEvent = [name: keyof ParserCallbacks, payload: unknown];

export function recordEvents(options: { stream?: boolean } = {}) {
  const events: ParserEvent[] = [];

  const record =
    (name: keyof ParserCallbacks) =>
    (payload: unknown): void => {
      events.push([name, structuredClone(payload)]);
    };

  const callbacks: ParserCallbacks = {
    artifactStarted: record('artifactStarted'),
    artifactFinished: record('artifactFinished'),
    actionStarted: record('actionStarted'),
    actionFinished: record('actionFinished'),
    ...(options.stream ? { fileProgress: record('fileProgress') } : {}),
  };

  return { events, callbacks, named: (name: keyof ParserCallbacks) => events.filter(([event]) => event === name) };
}

export interface FeedableParser {
  parse(messageId: string, input: string, isFinal?: boolean): string;
}

/**
 * Parses `input` as a message that arrives in pieces ending at `cuts`, then once
 * more complete (marked final when `final` is set). Returns the concatenated
 * display text, which is what the chat shows.
 */
export function feed(parser: FeedableParser, input: string, cuts: number[], final = false, messageId = 'message') {
  let output = '';

  for (const cut of [...cuts].sort((a, b) => a - b)) {
    output += parser.parse(messageId, input.slice(0, cut));
  }

  output += final ? parser.parse(messageId, input, true) : parser.parse(messageId, input);

  return output;
}

/** Every chunk boundary is a cut; the most fragmented way a message can arrive. */
export const everyCharacter = (input: string) => Array.from({ length: input.length }, (_, index) => index);

/** A message built from `pieces`, with arbitrary points where it was cut into chunks. */
export function messageWithCuts(pieces: fc.Arbitrary<string>) {
  return fc
    .array(pieces, { maxLength: 12 })
    .map((parts) => parts.join(''))
    .chain((input) =>
      fc.record({
        input: fc.constant(input),
        cuts: fc.uniqueArray(fc.integer({ min: 0, max: input.length }), { maxLength: 16 }),
      }),
    );
}
