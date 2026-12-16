import fc from 'fast-check';
import type { ParserCallbacks } from './message-parser';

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
    onArtifactOpen: record('onArtifactOpen'),
    onArtifactClose: record('onArtifactClose'),
    onActionOpen: record('onActionOpen'),
    onActionClose: record('onActionClose'),
    ...(options.stream ? { onActionStream: record('onActionStream') } : {}),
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
