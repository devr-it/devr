import { readNativeCallBlock, readXmlCallBlock, type PrintedFileWrite } from './text-tool-call-args';
export type TextFileWrite = PrintedFileWrite;

const notice =
  'The model wrote a file action in a form Devr cannot read, so nothing was saved. Retry, or pick a model that can use tools.';

const syntax = {
  '<tool_call>': { end: '</tool_call>', decode: readXmlCallBlock, label: 'xml' },
  '<|tool_call_start|>': { end: '<|tool_call_end|>', decode: readNativeCallBlock, label: 'native' },
};

const starts = Object.keys(syntax);

export function partialMarkerLength(text: string, from = 0) {
  const index = text.lastIndexOf('<');

  if (index < from || index < 0) {
    return 0;
  }

  const suffix = text.slice(index);

  return starts.some((tag) => tag.length > suffix.length && tag.startsWith(suffix)) ? suffix.length : 0;
}

/** Turns a file write into the text that replaces it; `key` stays the same each time the reply grows. */
type WriteRenderer = (key: string, writes: TextFileWrite[]) => string;

/** Replaces tool calls a model printed as text. Until the reply is final, a half-written call is held back. */
export function replacePrintedCalls(input: string, isFinal: boolean, renderWrites: WriteRenderer) {
  const chunks: string[] = [];

  let cursor = 0;

  const opening = /<tool_call>|<\|tool_call_start\|>/g;

  for (let match = opening.exec(input); match; match = opening.exec(input)) {
    const { end, decode, label } = syntax[match[0] as keyof typeof syntax];
    chunks.push(input.substring(cursor, match.index));

    const close = input.indexOf(end, opening.lastIndex);

    if (close < 0) {
      return chunks.join('') + (isFinal ? notice : '');
    }

    const body = input.substring(opening.lastIndex, close);
    const writes = decode(body);
    chunks.push(writes.length ? renderWrites([match.index, label, body].join(':'), writes) : notice);
    cursor = close + end.length;
    opening.lastIndex = cursor;
  }

  return (
    chunks.join('') + input.slice(cursor, isFinal ? input.length : input.length - partialMarkerLength(input, cursor))
  );
}
