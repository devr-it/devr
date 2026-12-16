import { useMemo, useState, useEffect, useRef } from 'react';
import { redirect, useLoaderData, useRevalidator } from 'react-router';
import type { LoaderFunctionArgs, MetaFunction } from 'react-router';
import { toast } from 'react-toastify';
import { StudioEmptyState, studioPrimaryAction, studioSecondaryAction } from '~/components/team/StudioEmptyState';
import { TimeAgo } from '~/components/ui/TimeAgo';
import { listProjectCards, type ProjectCard } from '~/lib/.server/team/projects';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { pageTitle } from '~/lib/brand';
import { classNames } from '~/utils/classNames';

export const meta: MetaFunction = () => [{ title: pageTitle('Projects') }];

export async function loader({ context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  const user = context.teamUser;

  if (!user) {
    return redirect('/login?next=/projects');
  }

  const projects = await withSql(env, (sql) => listProjectCards(sql, env, user));

  return { projects, me: { name: user.name, role: user.role } };
}

type Filter = 'all' | 'mine' | 'shared' | 'published';

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'mine', label: 'Mine' },
  { id: 'shared', label: 'Shared with me' },
  { id: 'published', label: 'Published' },
];

function hash(text: string) {
  let value = 0;

  for (const char of text) {
    value = (value * 31 + char.charCodeAt(0)) >>> 0;
  }

  return value;
}

// Monochrome cover tints; each project keeps its own.
const COVERS = [
  ['#111111', '#3A3A3C'],
  ['#2C2C2E', '#636366'],
  ['#48484A', '#8E8E93'],
  ['#1C1C1E', '#48484A'],
  ['#3A3A3C', '#AEAEB2'],
  ['#0B0B0D', '#2C2C2E'],
  ['#636366', '#C7C7CC'],
];

function initials(name: string | null) {
  return (
    (name ?? '?')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || '?'
  );
}

/** A brick-wall cover in the project's own colour, used until the app is published. */
function BrickCover({ project }: { project: ProjectCard }) {
  const [from, to] = COVERS[hash(project.id) % COVERS.length];
  const seed = hash(project.ref);
  const rows = 5;

  return (
    <div className="absolute inset-0 overflow-hidden" style={{ background: `linear-gradient(135deg, ${from}, ${to})` }}>
      <svg viewBox="0 0 200 125" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 h-full w-full">
        {Array.from({ length: rows }).map((_, row) =>
          Array.from({ length: 6 }).map((_unused, col) => {
            const x = col * 40 - (row % 2 ? 20 : 0) + 4;
            const lit = (seed >> ((row * 6 + col) % 24)) & 1;

            return (
              <rect
                key={`${row}-${col}`}
                x={x}
                y={row * 26 + 4}
                width="34"
                height="20"
                rx="5"
                fill="#fff"
                fillOpacity={lit ? 0.16 : 0.07}
              />
            );
          }),
        )}
      </svg>
      <span className="absolute right-4 top-2 text-[44px] font-bold leading-none tracking-[-0.04em] text-white/90">
        {project.name.trim()[0]?.toUpperCase() ?? 'B'}
      </span>
    </div>
  );
}

/** A live, scaled-down view of the published app. */
function LiveCover({ url }: { url: string }) {
  return (
    <div className="absolute inset-0 overflow-hidden bg-white">
      <iframe
        title="App preview"
        src={url}
        loading="lazy"
        tabIndex={-1}
        sandbox="allow-scripts allow-same-origin"
        className="pointer-events-none absolute left-0 top-0 origin-top-left border-0"
        style={{ width: '400%', height: '400%', transform: 'scale(0.25)' }}
      />
    </div>
  );
}

function ProjectTile({
  project,
  onDelete,
  onRemix,
}: {
  project: ProjectCard;
  onDelete: (project: ProjectCard) => void;
  onRemix: (project: ProjectCard) => void;
}) {
  const href = `/chat/${encodeURIComponent(project.ref)}`;

  return (
    <article className="group relative flex flex-col overflow-hidden rounded-[18px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[var(--studio-shadow-lg)]">
      <a href={href} className="relative block aspect-[16/10] overflow-hidden" aria-label={`Open ${project.name}`}>
        {project.app?.url ? <LiveCover url={project.app.url} /> : <BrickCover project={project} />}
        <div className="absolute bottom-3 left-3 flex gap-1.5">
          {project.app ? (
            <span
              className={classNames(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold backdrop-blur-md',
                project.app.live ? 'bg-green-600/90 text-white' : 'bg-black/55 text-white',
              )}
            >
              <span
                className={classNames('h-1.5 w-1.5 rounded-full', project.app.live ? 'bg-white' : 'bg-accent-300')}
              />
              {project.app.live ? 'Live' : 'Dev'}
            </span>
          ) : null}
          {project.access === 'view' ? (
            <span className="rounded-full bg-black/55 px-2 py-0.5 text-[10.5px] font-semibold text-white backdrop-blur-md">
              View only
            </span>
          ) : null}
        </div>
        {project.here.length > 0 ? (
          <span className="absolute right-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-black/60 py-0.5 pl-1 pr-2 text-[10.5px] font-semibold text-white backdrop-blur-md">
            <span className="relative flex h-4 w-4 items-center justify-center rounded-full bg-accent-500 text-[8px]">
              <span className="absolute inset-0 animate-ping rounded-full bg-accent-400 opacity-60" />
              <span className="relative">{initials(project.here[0])}</span>
            </span>
            {project.here.length === 1 ? `${project.here[0].split(' ')[0]} is here` : `${project.here.length} here`}
          </span>
        ) : null}
      </a>
      <div className="flex flex-1 flex-col gap-1 px-4 pb-3.5 pt-3">
        <div className="flex items-start gap-2">
          <a
            href={href}
            className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-[-0.01em] text-devr-elements-textPrimary"
          >
            {project.name}
          </a>
          <button
            type="button"
            aria-label={`Remix ${project.name}`}
            title="Remix: a copy of your own to change freely"
            onClick={() => onRemix(project)}
            className="-mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-transparent text-devr-elements-textTertiary opacity-0 transition-opacity hover:bg-devr-elements-background-depth-2 hover:text-devr-elements-textPrimary focus:opacity-100 group-hover:opacity-100"
          >
            <span className="i-ph:git-fork text-[15px]" />
          </button>
          {project.access === 'owner' ? (
            <button
              type="button"
              aria-label={`Delete ${project.name}`}
              onClick={() => onDelete(project)}
              className="-mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-transparent text-devr-elements-textTertiary opacity-0 transition-opacity hover:bg-red-500/10 hover:text-red-600 focus:opacity-100 group-hover:opacity-100"
            >
              <span className="i-ph:trash text-[15px]" />
            </button>
          ) : null}
        </div>
        {project.prompt && project.prompt !== project.name ? (
          <p className="line-clamp-2 text-[12.5px] leading-[1.45] text-devr-elements-textSecondary">{project.prompt}</p>
        ) : null}
        <div className="mt-auto flex items-center gap-2 pt-2 text-[11.5px] text-devr-elements-textTertiary">
          <span
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-accent-400 to-accent-600 text-[8.5px] font-semibold text-onaccent"
            title={project.owner ?? 'Team'}
          >
            {initials(project.owner)}
          </span>
          <span className="min-w-0 truncate">
            {project.mine ? 'You' : (project.owner ?? 'Team')} · edited{' '}
            <TimeAgo value={project.updatedAt} dateAfterDays={30} />
            {project.updatedBy && !project.mine ? ` by ${project.updatedBy.split(' ')[0]}` : ''}
          </span>
          {project.app ? (
            <a
              href={`/apps/${project.app.slug}`}
              className="ml-auto shrink-0 rounded-full px-1.5 py-0.5 hover:bg-devr-elements-background-depth-2 hover:text-devr-elements-textPrimary"
              title="Users & data"
            >
              <span className="i-ph:database inline-block align-[-2px]" />
            </a>
          ) : null}
        </div>
      </div>
    </article>
  );
}

/** Which projects each filter chip keeps. */
const KEEPS: Record<Filter, (project: ProjectCard) => boolean> = {
  all: () => true,
  mine: (project) => project.mine,
  shared: (project) => !project.mine,
  published: (project) => Boolean(project.app),
};

/** One project operation through /api/store; throws with the server's message, or `fallback`. */
async function callStore<T = unknown>(op: string, id: string, fallback: string, needsResult = false): Promise<T> {
  const response = await fetch('/api/store', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ op, args: { id } }),
  });

  const answer = (await response.json().catch(() => null)) as { result?: T; error?: string } | null;

  if (!response.ok || (needsResult && !answer?.result)) {
    throw new Error(answer?.error || fallback);
  }

  return answer?.result as T;
}

export default function ProjectsPage() {
  const { projects } = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [pendingDelete, setPendingDelete] = useState<ProjectCard | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;

      if (event.key === '/' && !(target && /input|textarea/i.test(target.tagName))) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };

    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const counts = useMemo(
    () => ({
      all: projects.length,
      mine: projects.filter((project) => project.mine).length,
      shared: projects.filter((project) => !project.mine).length,
      published: projects.filter((project) => project.app).length,
    }),
    [projects],
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const inFilter = KEEPS[filter];

    const matches = (project: ProjectCard) =>
      [project.name, project.prompt, project.owner].some((text) => (text ?? '').toLowerCase().includes(needle));

    return projects.filter((project) => inFilter(project) && (!needle || matches(project)));
  }, [projects, filter, query]);

  const [remixing, setRemixing] = useState(false);

  const remix = async (project: ProjectCard) => {
    if (remixing) {
      return;
    }

    setRemixing(true);

    try {
      const copy = await callStore<{ id: string; urlId?: string }>(
        'remixChat',
        project.id,
        'Could not remix this project.',
        true,
      );
      window.location.href = `/chat/${encodeURIComponent(copy.urlId ?? copy.id)}`;
    } catch (failure) {
      setRemixing(false);
      toast.error((failure as Error).message);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) {
      return;
    }

    setDeleting(true);
    setDeleteError(null);

    try {
      await callStore('deleteChat', pendingDelete.id, 'Could not delete the project.');
      setPendingDelete(null);
      revalidator.revalidate();
    } catch (failure) {
      setDeleteError((failure as Error).message);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="min-h-screen bg-devr-elements-background-depth-2">
      <main className="sy-page mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-10 lg:px-10">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[34px] font-bold tracking-[-0.03em] text-devr-elements-textPrimary">Projects</h1>
            <p className="mt-1 text-[15px] text-devr-elements-textSecondary">
              {projects.length === 0
                ? 'Everything you and your team build lives here.'
                : `${projects.length} project${projects.length === 1 ? '' : 's'} · ${counts.published} published`}
            </p>
          </div>
          <a
            href="/"
            className="inline-flex h-10 items-center gap-1.5 rounded-[12px] bg-accent-500 px-4 text-[14px] font-medium text-onaccent shadow-[var(--studio-shadow-sm)] transition-colors hover:bg-accent-600"
          >
            <span className="i-ph:plus-bold" /> New project
          </a>
        </div>

        <div className="mt-7 flex flex-wrap items-center gap-3">
          <div
            role="tablist"
            aria-label="Filter projects"
            className="flex max-w-full gap-1 overflow-x-auto rounded-[12px] bg-devr-elements-background-depth-3 p-1 [scrollbar-width:none]"
          >
            {FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={filter === item.id}
                onClick={() => setFilter(item.id)}
                className={classNames(
                  'inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] px-3 text-[13px] font-medium transition-colors',
                  filter === item.id
                    ? 'bg-devr-elements-background-depth-1 text-devr-elements-textPrimary shadow-sm'
                    : 'bg-transparent text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
                )}
              >
                {item.label}
                <span className="text-[11px] text-devr-elements-textTertiary">{counts[item.id]}</span>
              </button>
            ))}
          </div>
          <label className="relative flex w-full items-center sm:ml-auto sm:max-w-[320px]">
            <span className="i-ph:magnifying-glass pointer-events-none absolute left-3 text-devr-elements-textTertiary" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search projects"
              className="h-10 w-full rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 pl-9 pr-10 text-[14px] text-devr-elements-textPrimary outline-none placeholder:text-devr-elements-textTertiary focus:border-accent-400"
            />
            <kbd className="pointer-events-none absolute right-3 rounded-[5px] border border-devr-elements-borderColor px-1.5 text-[11px] text-devr-elements-textTertiary">
              /
            </kbd>
          </label>
        </div>

        {visible.length === 0 ? (
          projects.length === 0 ? (
            <StudioEmptyState
              icon="i-ph:sparkle"
              title="No projects yet"
              actions={
                <>
                  <a href="/" className={studioPrimaryAction}>
                    <span aria-hidden="true" className="i-ph:plus-bold" /> Start a project
                  </a>
                  <a href="/hub" className={studioSecondaryAction}>
                    Browse the Hub
                  </a>
                </>
              }
            >
              Describe an app in plain words on the home screen and Devr builds it. Everything you and your team build
              shows up here.
            </StudioEmptyState>
          ) : (
            <StudioEmptyState
              compact
              icon="i-ph:magnifying-glass"
              title="No projects match"
              actions={
                <button
                  type="button"
                  className={studioSecondaryAction}
                  onClick={() => {
                    setQuery('');
                    setFilter('all');
                  }}
                >
                  Clear search and filters
                </button>
              }
            >
              Try another word, or look in all projects.
            </StudioEmptyState>
          )
        ) : (
          <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {visible.map((project, index) => (
              <div key={project.id} className="sy-enter" style={{ ['--sy-i' as string]: index }}>
                <ProjectTile project={project} onDelete={setPendingDelete} onRemix={remix} />
              </div>
            ))}
          </div>
        )}
      </main>

      {pendingDelete ? (
        <div
          className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-title"
        >
          <div className="w-full max-w-sm rounded-[20px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-6 shadow-[var(--studio-shadow-lg)]">
            <h2 id="delete-title" className="text-[17px] font-semibold text-devr-elements-textPrimary">
              Delete “{pendingDelete.name}”?
            </h2>
            <p className="mt-2 text-[13.5px] leading-[1.5] text-devr-elements-textSecondary">
              The chat, files and saved versions are removed for everyone on the team. This cannot be undone.
              {pendingDelete.app ? ' Its published app stays online until you unpublish it.' : ''}
            </p>
            {deleteError ? <p className="mt-3 text-[13px] text-red-600">{deleteError}</p> : null}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setPendingDelete(null);
                  setDeleteError(null);
                }}
                className="h-9 rounded-[10px] bg-devr-elements-background-depth-3 px-4 text-[13.5px] font-medium text-devr-elements-textPrimary"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={confirmDelete}
                className="h-9 rounded-[10px] bg-red-600 px-4 text-[13.5px] font-medium text-white hover:bg-red-700 disabled:opacity-60"
              >
                {deleting ? 'Deleting…' : 'Delete project'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
