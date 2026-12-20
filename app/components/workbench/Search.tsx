import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { editorLine, groupHits, previewHit, toHits, type SearchHit } from './search-results';
import { searchWithRipgrep } from '~/lib/runtime/search/ripgrepClient';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import { WORK_DIR } from '~/utils/constants';
import { userMessage } from '~/utils/userMessage';

/** Wait this long after the last keystroke before searching. */
const DEBOUNCE_MS = 300;

/** Keep the spinner up at least this long so quick searches do not flicker. */
const SPINNER_FLOOR_MS = 300;

/** Fixed ripgrep options: the whole project, case-insensitive, at most 500 hits. */
const SEARCH_SCOPE = { projectRoot: WORK_DIR, limit: 500, caseInsensitive: true } as const;

type Outcome =
  | { phase: 'idle' }
  | { phase: 'searching' }
  | { phase: 'done'; hits: SearchHit[] }
  | { phase: 'failed'; message: string };

const describeError = (error: unknown) => userMessage(error, 'The search did not finish. Try again.');

/**
 * Debounced ripgrep over the project for `query`. A newer query, or unmount,
 * aborts the running search and drops its result.
 */
function useProjectSearch(query: string, onStart: () => void): Outcome {
  const [outcome, setOutcome] = useState<Outcome>({ phase: 'idle' });
  const generation = useRef(0);

  useEffect(() => {
    const mine = ++generation.current;

    if (query.trim() === '') {
      setOutcome({ phase: 'idle' });
      return undefined;
    }

    const abort = new AbortController();
    const timers: Array<ReturnType<typeof setTimeout>> = [];

    const begin = () => {
      const began = Date.now();
      setOutcome({ phase: 'searching' });
      onStart();

      // Hold the result back until the spinner has been visible long enough.
      const finish = (next: Outcome) => {
        if (mine === generation.current) {
          const wait = SPINNER_FLOOR_MS - (Date.now() - began);
          timers.push(setTimeout(() => setOutcome(next), Math.max(wait, 0)));
        }
      };

      const failed = (reason: unknown) => {
        // An aborted search was superseded on purpose; only real failures are shown.
        if (!abort.signal.aborted) {
          console.error('Project search failed', reason);
          finish({ phase: 'failed', message: describeError(reason) });
        }
      };

      searchWithRipgrep({ ...SEARCH_SCOPE, query, files: workbenchStore.files.get() }, abort.signal).then(
        (found) => finish({ phase: 'done', hits: toHits(found.matches, WORK_DIR) }),
        failed,
      );
    };

    timers.push(setTimeout(begin, DEBOUNCE_MS));

    return () => {
      timers.forEach(clearTimeout);
      abort.abort();
    };
  }, [query]);

  return outcome;
}

/** Open the hit's file in the editor and scroll to its line. */
function jumpTo(hit: SearchHit) {
  workbenchStore.setSelectedFile(hit.path);
  workbenchStore.setCurrentDocumentScrollPosition({ line: editorLine(hit.line), column: 0 });
}

function HitLine({ hit }: { hit: SearchHit }) {
  const shown = previewHit(hit);

  const activateByKey = (key: KeyboardEvent) => {
    if (key.key !== 'Enter' && key.key !== ' ') {
      return;
    }

    key.preventDefault();
    jumpTo(hit);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      title={`Line ${hit.line}`}
      onClick={() => jumpTo(hit)}
      onKeyDown={activateByKey}
      className="cursor-pointer py-1 pl-6 transition-colors hover:bg-devr-elements-background-depth-3"
    >
      <pre className="truncate font-mono text-xs text-devr-elements-textTertiary">
        {shown.clipped ? '...' : null}
        {shown.before}
        {shown.match ? (
          <span className="rounded bg-devr-elements-item-backgroundAccent px-1 text-devr-elements-item-contentAccent">
            {shown.match}
          </span>
        ) : null}
        {shown.after}
      </pre>
    </div>
  );
}

const STATUS_BOX = 'flex h-32 items-center justify-center';

/* The Search tab beside the file tree: find text across the project and jump to it. */
export function Search() {
  const [text, setText] = useState('');
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const outcome = useProjectSearch(text, () => setFolded(new Set()));
  const groups = useMemo(() => (outcome.phase === 'done' ? groupHits(outcome.hits) : []), [outcome]);

  const flip = (path: string) =>
    setFolded((before) => {
      const after = new Set(before);

      if (after.has(path)) {
        after.delete(path);
      } else {
        after.add(path);
      }

      return after;
    });

  return (
    <div className="flex h-full flex-col bg-devr-elements-background-depth-2">
      <div className="flex items-center p-3">
        <input
          type="text"
          value={text}
          placeholder="Search"
          aria-label="Search the project"
          onChange={(change) => setText(change.target.value)}
          className="w-full rounded-md bg-devr-elements-background-depth-3 px-2 py-1 text-devr-elements-textPrimary placeholder-devr-elements-textTertiary transition-all focus:outline-none"
        />
      </div>

      <div className="flex-1 overflow-auto py-2">
        {outcome.phase === 'searching' ? (
          <div className={`${STATUS_BOX} text-devr-elements-textTertiary`}>
            <span className="i-ph:circle-notch mr-2 animate-spin" /> Searching...
          </div>
        ) : null}
        {outcome.phase === 'failed' ? (
          <div role="alert" className={`${STATUS_BOX} px-3 text-center text-gray-500`}>
            Search failed: {outcome.message}
          </div>
        ) : null}
        {outcome.phase === 'done' && groups.length === 0 ? (
          <div className={`${STATUS_BOX} text-gray-500`}>No results found.</div>
        ) : null}

        {groups.map((group) => {
          const expanded = !folded.has(group.path);

          return (
            <section key={group.path} className="mb-2">
              <button
                type="button"
                title={group.path}
                aria-expanded={expanded}
                onClick={() => flip(group.path)}
                className="group flex w-full items-center gap-2 bg-transparent px-2 py-1 text-left text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-3"
              >
                <span
                  className="i-ph:caret-down-thin h-3 w-3 text-devr-elements-textSecondary transition-transform"
                  style={expanded ? { transform: 'rotate(180deg)' } : undefined}
                />
                <span className="text-sm font-normal">{group.name}</span>
                <span className="ml-auto flex h-5.5 w-5.5 items-center justify-center rounded-full bg-devr-elements-item-backgroundAccent text-xs text-devr-elements-item-contentAccent">
                  {group.hits.length}
                </span>
              </button>
              {expanded
                ? group.hits.map((hit, index) => <HitLine key={`${hit.line}:${hit.start}:${index}`} hit={hit} />)
                : null}
            </section>
          );
        })}
      </div>
    </div>
  );
}
