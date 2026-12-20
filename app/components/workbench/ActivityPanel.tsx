import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { classNames } from '~/utils/classNames';
import { userMessage } from '~/utils/userMessage';

/* A project's history: who created, saved, shared, published and promoted it. */

interface ActivityEvent {
  at: string;
  who: string | null;
  kind: 'created' | 'saved' | 'member' | 'release' | 'deploy' | 'share';
  text: string;
}

const ICON: Record<ActivityEvent['kind'], string> = {
  created: 'i-ph:sparkle',
  saved: 'i-ph:floppy-disk',
  member: 'i-ph:user-plus',
  release: 'i-ph:package',
  deploy: 'i-ph:rocket-launch',
  share: 'i-ph:share-network',
};

function when(iso: string) {
  const date = new Date(iso);
  const minutes = Math.round((Date.now() - date.getTime()) / 60_000);

  if (minutes < 60) {
    return minutes <= 1 ? 'just now' : `${minutes} min ago`;
  }

  if (minutes < 60 * 24) {
    return `${Math.round(minutes / 60)} h ago`;
  }

  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function ActivityPanel({ project, onClose }: { project: string; onClose: () => void }) {
  const [events, setEvents] = useState<ActivityEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/activity?project=${encodeURIComponent(project)}`, { credentials: 'same-origin' })
      .then(async (response) => {
        // A proxy or a restarting server can answer with a page instead of data.
        const isJson = (response.headers.get('content-type') ?? '').includes('json');
        const body = isJson ? ((await response.json()) as { events?: ActivityEvent[]; error?: string }) : null;

        if (!response.ok || !body) {
          throw new Error(body?.error ?? 'Could not load activity. Try again.');
        }

        setEvents(body.events ?? []);
      })
      .catch((reason) => setError(userMessage(reason, 'Could not load activity')));
  }, [project]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-[1500] flex justify-end bg-black/25"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <aside
        aria-label="Project activity"
        className="flex h-full w-full max-w-[380px] flex-col border-l border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[var(--studio-shadow-lg)]"
      >
        <header className="flex items-center justify-between border-b border-devr-elements-borderColor px-5 py-4">
          <h2 className="text-[15px] font-semibold text-devr-elements-textPrimary">Activity</h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-transparent text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-2"
          >
            <span className="i-ph:x text-base" />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {error && <p className="text-sm text-devr-elements-textSecondary">{error}</p>}
          {!error && events === null && <p className="text-sm text-devr-elements-textTertiary">Loading…</p>}
          {events && events.length === 0 && <p className="text-sm text-devr-elements-textTertiary">Nothing yet.</p>}
          <ol className="relative">
            {events?.map((event, index) => (
              <li key={`${event.at}-${index}`} className="relative flex gap-3 pb-5">
                {index < events.length - 1 && (
                  <span className="absolute left-[15px] top-8 h-[calc(100%-24px)] w-px bg-devr-elements-borderColor" />
                )}
                <span
                  className={classNames(
                    'flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-devr-elements-borderColor',
                    event.kind === 'deploy' || event.kind === 'release'
                      ? 'bg-accent-500 text-onaccent border-transparent'
                      : 'bg-devr-elements-background-depth-2 text-devr-elements-textSecondary',
                  )}
                >
                  <span className={classNames(ICON[event.kind], 'text-[15px]')} />
                </span>
                <div className="min-w-0 pt-1">
                  <p className="text-[13.5px] leading-snug text-devr-elements-textPrimary">
                    <span className="font-medium">{event.who ?? 'Someone'}</span> {event.text}
                  </p>
                  <p className="mt-0.5 text-[12px] text-devr-elements-textTertiary">{when(event.at)}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </aside>
    </div>,
    document.body,
  );
}
