import type { BundledLanguage, BundledTheme, Highlighter } from 'shiki';

/*
 * The work behind the highlighting worker, kept apart from the worker's
 * message wiring so it can be tested without a worker.
 *
 * Every request gets an answer. Code shiki cannot colour comes back as
 * escaped plain text; when the highlighter itself could not start, the
 * answer also carries an error so the page knows not to cache it.
 */

export interface HighlightRequest {
  id: string;
  code: string;
  language: BundledLanguage;
  theme?: BundledTheme;
}

export interface HighlightResponse {
  id: string;
  html: string;
  error?: string;
}

/** Loaded up front because answers mostly use them. */
export const PRELOADED_LANGUAGES: BundledLanguage[] = [
  'javascript',
  'typescript',
  'jsx',
  'tsx',
  'python',
  'html',
  'css',
  'json',
  'markdown',
  'bash',
  'shell',
  'sql',
  'yaml',
];

export const PRELOADED_THEMES: BundledTheme[] = ['dark-plus', 'light-plus'];

const DEFAULT_THEME: BundledTheme = 'dark-plus';

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };

export function plainHtml(code: string): string {
  return `<pre><code>${code.replace(/[&<>"']/g, (char) => ENTITIES[char])}</code></pre>`;
}

type HighlighterFactory = () => Promise<Highlighter>;

/**
 * Returns a function that answers highlight requests. The highlighter is
 * created on first use and shared; if creating it fails, the next request
 * tries again rather than waiting on the failed attempt.
 */
export function createHighlightService(createHighlighter: HighlighterFactory) {
  let starting: Promise<Highlighter> | undefined;

  const highlighter = () => {
    starting ??= createHighlighter().catch((error: unknown) => {
      starting = undefined;
      throw error;
    });

    return starting;
  };

  async function colour(shiki: Highlighter, code: string, language: BundledLanguage, theme: BundledTheme) {
    if (!shiki.getLoadedThemes().includes(theme)) {
      await shiki.loadTheme(theme);
    }

    if (!shiki.getLoadedLanguages().includes(language)) {
      await shiki.loadLanguage(language);
    }

    return shiki.codeToHtml(code, { lang: language, theme });
  }

  async function answer(request: HighlightRequest): Promise<HighlightResponse> {
    const { id, code, language, theme = DEFAULT_THEME } = request;

    let shiki: Highlighter;

    try {
      shiki = await highlighter();
    } catch (error) {
      return {
        id,
        html: plainHtml(code),
        error: error instanceof Error ? error.message : 'Highlighter failed to start',
      };
    }

    try {
      return { id, html: await colour(shiki, code, language, theme) };
    } catch {
      // An unknown language or theme: show the code as it is.
      return { id, html: plainHtml(code) };
    }
  }

  return { answer, warmUp: () => highlighter().then(() => undefined) };
}
