import { createCodeFenceState, rewriteCodeFences, type CodeFenceState } from './code-fence-actions';
import { fileArtifactMarkup } from './devr-markup';
import { StreamingMessageParser, type StreamingMessageParserOptions } from './message-parser';
import { normalizeTextToolCalls, type TextFileWrite } from './text-tool-calls';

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
export class EnhancedStreamingMessageParser extends StreamingMessageParser {
  #fences = new Map<string, CodeFenceState>();

  constructor(options: StreamingMessageParserOptions = {}) {
    super(options);
  }

  parse(messageId: string, input: string, isFinal = false): string {
    let fences = this.#fences.get(messageId);

    if (!fences) {
      fences = createCodeFenceState();
      this.#fences.set(messageId, fences);
    }

    const withToolCalls = normalizeTextToolCalls(input, isFinal, renderWrites);

    return super.parse(messageId, rewriteCodeFences(fences, withToolCalls, isFinal));
  }

  reset() {
    super.reset();
    this.#fences.clear();
  }
}
