import {
  ACTION_TAG,
  ARTIFACT_TAG,
  QUICK_ACTIONS_MAX_LENGTH,
  QUICK_ACTIONS_TAG,
  artifactPlaceholder,
  attribute,
  closingTag,
  partialSuffixLength,
  renderQuickActions,
  scanLiteral,
  scanOpenTag,
} from './devr-markup';
import type { ActionType, DevrAction, FileAction } from '~/types/actions';
import type { DevrArtifactData } from '~/types/artifact';
import * as logging from '~/utils/logger';

const log = logging.createScopedLogger('MarkupDecoder');

/** Which message a placeholder or artifact belongs to. */
type MessageRef = { messageId: string; artifactId?: string };

export type ArtifactCallbackData = DevrArtifactData & MessageRef;

/** One action reported to the listeners, with the artifact and message it sits in. */
export type ActionCallbackData = Required<MessageRef> & { actionId: string; action: DevrAction };

type Listener<T> = (data: T) => void;

export type ArtifactCallback = Listener<ArtifactCallbackData>;
export type ActionCallback = Listener<ActionCallbackData>;

/** Renders what stands in for an artifact in the display text. */
type PlaceholderRenderer = (ref: MessageRef) => string;

export type DecoderEvent =
  | { kind: 'artifact'; phase: 'open' | 'close'; data: ArtifactCallbackData }
  | { kind: 'action'; phase: 'open' | 'stream' | 'close'; data: ActionCallbackData };

export type MarkupDecoderOptions = {
  artifactElement?: PlaceholderRenderer;
  onEvent?: Listener<DecoderEvent>;
};

const ARTIFACT_CLOSE = closingTag(ARTIFACT_TAG);
const ACTION_CLOSE = closingTag(ACTION_TAG);
const QUICK_ACTIONS_CLOSE = closingTag(QUICK_ACTIONS_TAG);
const KNOWN_ACTION_TYPES = new Set<string | undefined>(['file', 'shell', 'start']);

interface OpenAction {
  id: string;
  type: ActionType;
  filePath?: string;
  bodyStart: number;

  /** No closing tag starts before this offset; saves rescanning a long body on every chunk. */
  searchFrom: number;
  streamed: string;
}

/**
 * Where one message's parse stopped. `cursor` is an offset into the message
 * text: everything before it has been turned into output and callbacks, and the
 * text from it onwards is read again on the next call.
 */
interface Session {
  cursor: number;
  artifact?: DevrArtifactData;
  action?: OpenAction;
  artifactCount: number;
  actionCount: number;
}

/** Result of one step: the offset to continue from, or `WAIT` when the text so far cannot be decided. */
const WAIT = -1;

/**
 * Turns a model message into display text while reporting the artifacts and
 * actions it carries.
 *
 * `parse` is called repeatedly with the whole message as it grows and returns
 * only the display text that is new since the previous call. Artifacts are
 * replaced by a placeholder element; text inside an artifact never reaches the
 * output. A tag that is still arriving is held back, so splitting the same
 * message at different points produces the same output and callbacks.
 */
export class MarkupDecoder {
  #sessions = new Map<string, Session>();

  readonly #emit?: Listener<DecoderEvent>;
  readonly #placeholder: PlaceholderRenderer;

  constructor(options?: MarkupDecoderOptions) {
    this.#emit = options?.onEvent;
    this.#placeholder = options?.artifactElement ?? artifactPlaceholder;
  }

  parse(messageId: string, input: string): string {
    let session = this.#sessions.get(messageId);

    if (!session) {
      session = { cursor: 0, artifactCount: 0, actionCount: 0 };
      this.#sessions.set(messageId, session);
    }

    const output: string[] = [];

    while (session.cursor < input.length) {
      let next: number;

      if (session.action) {
        next = this.#readAction(messageId, session, input);
      } else if (session.artifact) {
        next = this.#readArtifact(messageId, session, input);
      } else {
        next = this.#readText(messageId, session, input, output);
      }

      if (next === WAIT) {
        break;
      }

      session.cursor = next;
    }

    return output.join('');
  }

  reset() {
    this.#sessions.clear();
  }

  /* ------------------------------------------------------------ text */

  #readText(messageId: string, session: Session, input: string, output: string[]): number {
    const start = session.cursor;
    const tagStart = input.indexOf('<', start);

    if (tagStart === -1) {
      output.push(input.slice(start));
      return input.length;
    }

    if (tagStart > start) {
      output.push(input.slice(start, tagStart));
      return tagStart;
    }

    const artifact = scanOpenTag(input, start, ARTIFACT_TAG);

    if (artifact.kind === 'tag') {
      this.#openArtifact(messageId, session, attribute(artifact.attributes, 'title'), artifact.attributes, output);
      return artifact.end;
    }

    const quickActions = scanOpenTag(input, start, QUICK_ACTIONS_TAG);

    if (quickActions.kind === 'tag') {
      const blockEnd = input.indexOf(QUICK_ACTIONS_CLOSE, quickActions.end);
      const limit = quickActions.end + QUICK_ACTIONS_MAX_LENGTH;

      if (blockEnd !== -1 && blockEnd <= limit) {
        output.push(renderQuickActions(input.slice(quickActions.end, blockEnd)));
        return blockEnd + QUICK_ACTIONS_CLOSE.length;
      }

      if (input.length < limit + QUICK_ACTIONS_CLOSE.length) {
        return WAIT;
      }
    } else if (quickActions.kind === 'pending' || artifact.kind === 'pending') {
      return WAIT;
    }

    output.push('<');

    return start + 1;
  }

  #openArtifact(
    messageId: string,
    session: Session,
    title: string | undefined,
    attributes: ReadonlyMap<string, string>,
    output: string[],
  ) {
    if (!title) {
      log.warn('An artifact arrived without a title');
    }

    const id = `${messageId}-${session.artifactCount++}`;
    const artifact = { id, title: title as string, type: attribute(attributes, 'type') } satisfies DevrArtifactData;

    session.artifact = artifact;
    this.#emit?.({ kind: 'artifact', phase: 'open', data: { messageId, artifactId: id, ...artifact } });
    output.push(this.#placeholder({ messageId, artifactId: id }));
  }

  /* -------------------------------------------------------- artifact */

  #readArtifact(messageId: string, session: Session, input: string): number {
    const artifact = session.artifact!;
    const start = session.cursor;
    const tagStart = input.indexOf('<', start);

    // Text between actions belongs to the artifact and is not displayed.
    if (tagStart === -1) {
      return input.length;
    }

    if (tagStart > start) {
      return tagStart;
    }

    const action = scanOpenTag(input, start, ACTION_TAG);

    if (action.kind === 'tag') {
      this.#openAction(messageId, session, action.attributes, action.end);
      return action.end;
    }

    const close = scanLiteral(input, start, ARTIFACT_CLOSE);

    if (close === 'match') {
      session.artifact = undefined;
      this.#emit?.({ kind: 'artifact', phase: 'close', data: { messageId, artifactId: artifact.id, ...artifact } });

      return start + ARTIFACT_CLOSE.length;
    }

    return action.kind === 'pending' || close === 'pending' ? WAIT : start + 1;
  }

  /* ---------------------------------------------------------- action */

  #openAction(messageId: string, session: Session, attributes: ReadonlyMap<string, string>, bodyStart: number) {
    const type = attribute(attributes, 'type') as ActionType;

    const action: OpenAction = {
      id: String(session.actionCount++),
      type,
      bodyStart,
      searchFrom: bodyStart,
      streamed: '',
    };

    const filePath = type === 'file' ? attribute(attributes, 'filePath') : undefined;

    if (filePath) {
      action.filePath = filePath;
    } else if (type === 'file') {
      /*
       * Kept so the model's text is not lost, but it cannot be written. The
       * attributes are logged because the usual cause is a misspelt name.
       */
      const seen = JSON.stringify(Object.fromEntries(attributes));
      log.warn(`Skipped a file action without a filePath. Attributes: ${seen}`);
    } else if (!KNOWN_ACTION_TYPES.has(type)) {
      log.warn(`Unknown action type '${type}'`);
    }

    session.action = action;
    this.#emitAction('open', messageId, session, action, '');
  }

  #readAction(messageId: string, session: Session, input: string): number {
    const action = session.action!;
    const closeAt = input.indexOf(ACTION_CLOSE, action.searchFrom);

    if (closeAt === -1) {
      action.searchFrom = Math.max(action.bodyStart, input.length - ACTION_CLOSE.length + 1);

      if (action.type === 'file') {
        const visible = input.slice(action.bodyStart, input.length - partialSuffixLength(input, ACTION_CLOSE));
        const content = prepareFileContent(visible, action.filePath);

        if (content !== action.streamed) {
          action.streamed = content;
          this.#emitAction('stream', messageId, session, action, content);
        }
      }

      return WAIT;
    }

    const body = input.slice(action.bodyStart, closeAt).trim();
    const content = action.type === 'file' ? prepareFileContent(body, action.filePath) + '\n' : body;

    session.action = undefined;
    this.#emitAction('close', messageId, session, action, content);

    return closeAt + ACTION_CLOSE.length;
  }

  #emitAction(
    phase: 'open' | 'stream' | 'close',
    messageId: string,
    session: Session,
    action: OpenAction,
    content: string,
  ) {
    if (!this.#emit) {
      return;
    }

    const payload =
      action.type === 'file'
        ? ({ type: 'file', filePath: action.filePath as string, content } satisfies FileAction)
        : ({ type: action.type, content } as DevrAction);

    this.#emit({
      kind: 'action',
      phase,
      data: { artifactId: session.artifact!.id, messageId, actionId: action.id, action: payload },
    });
  }
}

/**
 * File bodies are often wrapped in a Markdown code fence and have `<`/`>`
 * escaped by the model. Both are undone, except for Markdown files, where a
 * fence is real content.
 */
function prepareFileContent(content: string, filePath: string | undefined): string {
  if (filePath && /\.md$/i.test(filePath)) {
    return content;
  }

  return unwrapCodeFence(content).replaceAll('&lt;', '<').replaceAll('&gt;', '>');
}

/**
 * Returns the inside of `content` when the whole of it is one fenced block
 * (an opening ```lang line, the body, a closing ``` line); otherwise `content`.
 */
function unwrapCodeFence(content: string): string {
  const text = content.trimStart();
  const openingEnd = text.indexOf('\n');

  if (!text.startsWith('```') || openingEnd === -1 || !/^\w*$/.test(text.slice(3, openingEnd))) {
    return content;
  }

  const rest = text.slice(openingEnd + 1).trimEnd();

  if (!rest.endsWith('```')) {
    return content;
  }

  const beforeClosing = rest.slice(0, -3);
  const body = beforeClosing.trimEnd();
  const gap = beforeClosing.slice(body.length);
  const lineBreak = gap.indexOf('\n');

  // The closing fence has to be on its own line.
  if (lineBreak === -1) {
    return content;
  }

  return body + gap.slice(0, lineBreak);
}
