import { createCodeFenceState, rewriteCodeFences, type CodeFenceState } from './code-fence-actions';
import { fileArtifactMarkup } from './devr-markup';
import { MarkupDecoder, type MarkupDecoderOptions } from './markup-decoder';
import { replacePrintedCalls, type TextFileWrite } from './text-tool-calls';

const renderWrites = (_key: string, writes: TextFileWrite[]) =>
  writes.map((write) => fileArtifactMarkup(write.filePath, write.content)).join('');

/**
 * The streaming parser for chat messages from any model.
 *
 * Before the text reaches the tag parser it passes two rewriting stages, each
 * of which only ever extends what it produced for the shorter message:
 *
 * 1. File writes a model printed as text tool calls (`<|tool_call_start|>…` or
 *    `<tool_call>…`) become file artifacts.
 * 2. Markdown code blocks that name a project file, and blocks of shell
 *    commands, become artifacts (see `code-fence-actions.ts`).
 *
 * `isFinal` says the message is complete: text held back in case it was the
 * start of something is then shown as written.
 */
export class ReplyDecoder {
  readonly #markup: MarkupDecoder;
  #fences = new Map<string, CodeFenceState>();

  constructor(options: MarkupDecoderOptions = {}) {
    this.#markup = new MarkupDecoder(options);
  }

  parse(messageId: string, input: string, isFinal = false): string {
    let fences = this.#fences.get(messageId);

    if (!fences) {
      fences = createCodeFenceState();
      this.#fences.set(messageId, fences);
    }

    const withToolCalls = replacePrintedCalls(input, isFinal, renderWrites);

    return this.#markup.parse(messageId, rewriteCodeFences(fences, withToolCalls, isFinal));
  }

  reset() {
    this.#markup.reset();
    this.#fences.clear();
  }
}
