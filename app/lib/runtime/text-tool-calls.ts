import { readNativeCallBlock, readXmlCallBlock, type PrintedFileWrite } from './text-tool-call-args';

/*
 * Some models print tool calls as text instead of calling tools. This finds
 * those printed calls in a streaming message and replaces each one that
 * writes files with whatever `renderWrites` returns (file artifacts in the
 * chat parser). A call that is not a file write becomes a short notice.
 *
 * The function is called again with the whole message every time it grows,
 * so its output for a longer message only ever extends its output for a
 * shorter one: text that might turn into a call marker is held back until
 * the next chunk shows what it is.
 */

export type TextFileWrite = PrintedFileWrite;

interface CallMarker {
  open: string;
  close: string;
  read: (block: string) => PrintedFileWrite[];
  kind: 'native' | 'xml';
}

const MARKERS: readonly CallMarker[] = [
  { open: '<|tool_call_start|>', close: '<|tool_call_end|>', read: readNativeCallBlock, kind: 'native' },
  { open: '<tool_call>', close: '</tool_call>', read: readXmlCallBlock, kind: 'xml' },
];

const UNSUPPORTED_NOTICE =
  'The selected model returned an unsupported tool call instead of a Devr file action. Choose a model with tool-calling support or ask it to use a Devr artifact.';

/** The earliest call marker at or after `from`. */
function nextMarker(text: string, from: number): { marker: CallMarker; at: number } | undefined {
  let found: { marker: CallMarker; at: number } | undefined;

  for (const marker of MARKERS) {
    const at = text.indexOf(marker.open, from);

    if (at !== -1 && (!found || at < found.at)) {
      found = { marker, at };
    }
  }

  return found;
}

/**
 * Length of the longest tail of `text` (after `from`) that is the beginning
 * of a call marker, such as "<" or "<tool_c"; 0 when there is none.
 */
export function partialMarkerLength(text: string, from = 0): number {
  let longest = 0;

  for (const { open } of MARKERS) {
    const most = Math.min(open.length - 1, text.length - from);

    for (let length = most; length > longest; length--) {
      if (open.startsWith(text.slice(text.length - length))) {
        longest = length;
        break;
      }
    }
  }

  return longest;
}

export function normalizeTextToolCalls(
  input: string,
  isFinal: boolean,
  renderWrites: (key: string, writes: TextFileWrite[]) => string,
): string {
  let output = '';
  let cursor = 0;

  for (;;) {
    const next = nextMarker(input, cursor);

    if (!next) {
      /*
       * While streaming, hold back a tail that may still become a marker. On
       * the final chunk no more text is coming, so that tail is plain text.
       */
      const held = isFinal ? 0 : partialMarkerLength(input, cursor);
      return output + input.slice(cursor, input.length - held);
    }

    output += input.slice(cursor, next.at);

    const blockStart = next.at + next.marker.open.length;
    const blockEnd = input.indexOf(next.marker.close, blockStart);

    if (blockEnd === -1) {
      // The call is still arriving; a message that ends inside one never finished it.
      return isFinal ? output + UNSUPPORTED_NOTICE : output;
    }

    const block = input.slice(blockStart, blockEnd);
    const writes = next.marker.read(block);

    output += writes.length > 0 ? renderWrites(`${next.at}:${next.marker.kind}:${block}`, writes) : UNSUPPORTED_NOTICE;
    cursor = blockEnd + next.marker.close.length;
  }
}
