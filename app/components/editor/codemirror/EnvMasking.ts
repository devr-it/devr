import {
  Decoration,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from '@codemirror/view';

/** True for dotenv files: `.env`, `.env.local`, `config/.env` and the like. */
export function isEnvFile(path: string | undefined): boolean {
  if (!path) {
    return false;
  }

  return path.endsWith('.env') || path.includes('.env.') || path.includes('/.env');
}

/**
 * Where the secret sits on one dotenv line, as offsets within the line: the
 * text after the first `=`. Comments, lines without a key or without a value
 * give null.
 */
export function secretSpan(lineText: string): { start: number; end: number } | null {
  if (lineText.trim().startsWith('#')) {
    return null;
  }

  const equals = lineText.indexOf('=');

  if (equals < 1 || equals === lineText.length - 1) {
    return null;
  }

  return { start: equals + 1, end: lineText.length };
}

/* Stands in for a secret: one asterisk per hidden character. */
class Stars extends WidgetType {
  constructor(readonly hidden: string) {
    super();
  }

  eq(other: Stars) {
    return this.hidden === other.hidden;
  }

  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-masked-text';
    el.textContent = '*'.repeat(this.hidden.length);

    return el;
  }

  ignoreEvent() {
    return false;
  }
}

function maskSecrets(view: EditorView, path: string | undefined): DecorationSet {
  if (!isEnvFile(path)) {
    return Decoration.none;
  }

  const { doc } = view.state;
  const masks = [];

  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    const span = secretSpan(line.text);

    if (span) {
      const widget = new Stars(line.text.slice(span.start, span.end));
      masks.push(Decoration.replace({ widget, inclusive: true }).range(line.from + span.start, line.to));
    }
  }

  return Decoration.set(masks);
}

/**
 * Hides the values in dotenv files behind asterisks so secrets are not shown
 * on screen; the file itself is untouched. `getFilePath` is read on every
 * rebuild, so one extension follows the editor across files.
 */
export function createEnvMaskingExtension(getFilePath: () => string | undefined) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = maskSecrets(view, getFilePath());
      }

      update(change: Pick<ViewUpdate, 'docChanged' | 'viewportChanged' | 'view'>) {
        if (change.docChanged || change.viewportChanged) {
          this.decorations = maskSecrets(change.view, getFilePath());
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}
