import { useEffect, useRef, useState, memo } from 'react';
import { toast } from 'react-toastify';
import type { BundledLanguage } from 'shiki';
import {
  type PlainLanguage,
  escapeCodeHtml,
  isPlainLanguage,
  plainCodeHtml,
  streamingCodeHtml,
} from './code-block-html';
import { sanitizeCodeHtml } from '~/lib/security/sanitize';
import { classNames as cx } from '~/utils/classNames';
import { createScopedLogger } from '~/utils/logger';
import { highlightCode } from '~/utils/syntax-highlighter-client';

const log = createScopedLogger('ChatCodeBlock');

const COPIED_FOR_MS = 2000;

type CodeTheme = 'dark-plus' | 'light-plus';

/*
 * `disableCopy` hides the copy button; `isStreaming` is set while the reply is
 * still arriving, and the block stays unhighlighted until it ends.
 */
type CodeBlockProps = Partial<Record<'disableCopy' | 'isStreaming', boolean>> & {
  code: string;
  className?: string;
  language?: PlainLanguage | BundledLanguage;
  theme?: CodeTheme;
};

/** The HTML for the block: highlighted once the highlighter answers, the bare escaped code until then. */
function useCodeHtml(code: string, language: string, theme: CodeTheme, streaming: boolean) {
  const [html, setHtml] = useState<string>();

  useEffect(() => {
    if (streaming) {
      setHtml(streamingCodeHtml(code));
      return undefined;
    }

    if (isPlainLanguage(language)) {
      setHtml(plainCodeHtml(code));
      return undefined;
    }

    let current = true;

    highlightCode(code, language as BundledLanguage, theme)
      .then((highlighted) => {
        if (current) {
          setHtml(highlighted);
        }
      })
      .catch((error: unknown) => log.error(`Could not highlight ${language}`, error));

    return () => {
      current = false;
    };
  }, [streaming, theme, language, code]);

  return html ?? `<pre class="shiki"><code>${escapeCodeHtml(code)}</code></pre>`;
}

function CopyButton({ code }: { code: string }) {
  const [justCopied, setJustCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    if (justCopied) {
      return;
    }

    try {
      await navigator.clipboard.writeText(code);
    } catch (error) {
      log.error('Copy failed', error);
      toast.error('Could not copy the code');

      return;
    }

    setJustCopied(true);
    timer.current = setTimeout(() => setJustCopied(false), COPIED_FOR_MS);
  };

  return (
    <div
      className={cx(
        'absolute right-[10px] top-[10px] z-10 flex items-center justify-center rounded-md text-lg',
        justCopied ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100',
      )}
    >
      {justCopied && (
        <span
          role="status"
          className="flex h-[30px] items-center rounded-l-md border-r border-gray-300 bg-white px-1.5 text-xs text-gray-500"
        >
          Copied
        </span>
      )}
      <button
        type="button"
        title="Copy Code"
        aria-label="Copy code"
        onClick={() => void copy()}
        className={cx(
          'flex items-center justify-center bg-accent-500 p-[6px] transition-theme',
          justCopied ? 'rounded-r-md' : 'rounded-md',
        )}
      >
        <span className="i-ph:clipboard-text-duotone" />
      </button>
    </div>
  );
}

/** A fenced code block in a chat reply, syntax highlighted, with a copy button. */
function CodeBlockView(props: CodeBlockProps) {
  const { code, className } = props;
  const html = useCodeHtml(code, props.language ?? 'plaintext', props.theme ?? 'dark-plus', props.isStreaming === true);

  const safeHtml = sanitizeCodeHtml(html);

  return (
    <div className={cx('group relative text-left', className)}>
      {props.disableCopy ? null : <CopyButton code={code} />}
      <div dangerouslySetInnerHTML={{ __html: safeHtml }} />
    </div>
  );
}

export const CodeBlock = memo(CodeBlockView);
