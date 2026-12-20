import { useStore } from '@nanostores/react';
import { useEffect, useState } from 'react';
import { MemorySection } from './MemorySection';
import { SecretsSection } from './SecretsSection';
import { LocalDateTime } from '~/components/ui/TimeAgo';
import { useCanEdit } from '~/lib/hooks/useCanEdit';
import { useTeamDefaults } from '~/lib/hooks/useTeamDefaults';
import { chatId } from '~/lib/persistence/history/useChatHistory';
import { buildBriefStore, setBuildBrief } from '~/lib/stores/conversation/build-brief';
import { libraryItems, loadLibrary, projectSelection, saveProjectSelection } from '~/lib/stores/library';
import { STACKS } from '~/lib/team/build-brief';
import { MAX_PROJECT_SKILLS } from '~/lib/team/library';
import { classNames } from '~/utils/classNames';
import { userMessage } from '~/utils/userMessage';

/*
 * The Data and Settings tabs of the project panel. Data reads the published
 * app's built-in backend (users and records); Settings holds the project's
 * design system, skills and build choices.
 */

interface AppInfo {
  app: { slug: string; name: string } | null;
  envs: Partial<Record<'dev' | 'prod', { number: number; url: string | null }>>;
  backend: { configured: boolean };

  /** May see Prod's users and data (the project owner or an admin). */
  canManageProd?: boolean;
}

interface AdminState {
  env: 'dev' | 'prod';
  canManage: boolean;
  users: { id: string; email: string; name: string; role: string; disabled: boolean; lastLoginAt: string | null }[];
  collections: { name: string; count: number }[];
  records: {
    collection: string;
    total: number;
    offset: number;
    items: { id: string; data: Record<string, unknown>; updatedAt: string }[];
  } | null;
}

function useAppInfo(project: string | undefined) {
  const [info, setInfo] = useState<AppInfo | null | 'none'>(null);

  useEffect(() => {
    if (!project) {
      setInfo('none');
      return;
    }

    fetch(`/api/apps?project=${encodeURIComponent(project)}`, { credentials: 'same-origin' })
      .then((response) => (response.ok ? (response.json() as Promise<AppInfo>) : null))
      .then((next) => setInfo(next ?? 'none'))
      .catch(() => setInfo('none'));
  }, [project]);

  return info;
}

/** A stored value as table text: a dash for nothing, JSON for objects and arrays. */
function cellText(value: unknown): string {
  switch (typeof value) {
    case 'undefined':
      return '—';
    case 'object':
      return value === null ? '—' : JSON.stringify(value);
    default:
      return String(value);
  }
}

/** One page of a published app's backend data, for the Data tab. */
async function fetchAdminPage(query: { slug: string; env: string; offset: number; collection: string | null }) {
  const search = new URLSearchParams({ slug: query.slug, env: query.env, offset: String(query.offset) });

  if (query.collection) {
    search.set('collection', query.collection);
  }

  const reply = await fetch(`/api/app-data?${search}`, { credentials: 'same-origin' });
  const payload = (await reply.json()) as AdminState & { error?: string };

  if (!reply.ok) {
    throw new Error(payload.error ?? 'Could not load data');
  }

  return payload;
}

function Empty({ icon, title, text }: { icon: string; title: string; text: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
      <span className={classNames(icon, 'text-3xl text-devr-elements-textTertiary')} />
      <p className="text-[15px] font-medium text-devr-elements-textPrimary">{title}</p>
      <p className="max-w-[360px] text-[13px] text-devr-elements-textSecondary">{text}</p>
    </div>
  );
}

const pill = (active: boolean) =>
  classNames(
    'rounded-full px-3 py-1 text-[12.5px]',
    active
      ? 'bg-accent-500 text-onaccent'
      : 'bg-transparent text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
  );

/** A stack option: filled when it is the current choice, outlined otherwise. */
const stackChip = (current: boolean) =>
  `inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12.5px] ${
    current
      ? 'border-transparent bg-accent-500 text-onaccent'
      : 'border-devr-elements-borderColor bg-transparent text-devr-elements-textSecondary hover:text-devr-elements-textPrimary'
  }`;

export function DataPanel() {
  const project = useStore(chatId);
  const info = useAppInfo(project);
  const [env, setEnv] = useState<'dev' | 'prod'>('dev');
  const [collection, setCollection] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [state, setState] = useState<AdminState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const slug = info && info !== 'none' ? info.app?.slug : undefined;

  // Prod holds real customers' data: only those who may manage Prod get its tab.
  const showProd = Boolean(info && info !== 'none' && info.canManageProd);

  useEffect(() => {
    if (slug) {
      setLoadError(null);
      fetchAdminPage({ slug, env, offset, collection }).then(setState, (reason: unknown) =>
        setLoadError(userMessage(reason, 'Could not load data')),
      );
    }
  }, [slug, env, collection, offset]);

  if (info === null) {
    return <Empty icon="i-svg-spinners:90-ring-with-bg" title="Loading" text="" />;
  }

  if (!slug) {
    return (
      <Empty
        icon="i-ph:database"
        title="No data yet"
        text="Publish the app to get its built-in backend: sign-in, users and saved records show up here for Dev and Prod."
      />
    );
  }

  const records = state?.records;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-devr-elements-background-depth-1">
      <div className="flex items-center gap-2 border-b border-devr-elements-borderColor px-4 py-2.5">
        {showProd ? (
          <div className="flex rounded-full border border-devr-elements-borderColor p-0.5">
            {(['dev', 'prod'] as const).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => {
                  setEnv(value);
                  setCollection(null);
                  setOffset(0);
                }}
                className={pill(env === value)}
              >
                {value === 'dev' ? 'Dev' : 'Prod'}
              </button>
            ))}
          </div>
        ) : null}
        <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
          <button
            type="button"
            onClick={() => {
              setCollection(null);
              setOffset(0);
            }}
            className={pill(collection === null)}
          >
            Users · {state?.users.length ?? 0}
          </button>
          {state?.collections.map((item) => (
            <button
              key={item.name}
              type="button"
              onClick={() => {
                setCollection(item.name);
                setOffset(0);
              }}
              className={pill(collection === item.name)}
            >
              {item.name} · {item.count}
            </button>
          ))}
        </div>
        <a
          href={`/apps/${slug}?env=${env}`}
          target="_blank"
          rel="noreferrer"
          className="shrink-0 text-[12.5px] text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
        >
          Manage ↗
        </a>
      </div>
      <div className="flex-1 overflow-auto">
        {loadError && <p className="p-4 text-sm text-devr-elements-textSecondary">{loadError}</p>}
        {!loadError && state && collection === null && (
          <table className="w-full text-left text-[12.5px]">
            <thead className="sticky top-0 bg-devr-elements-background-depth-2 text-devr-elements-textTertiary">
              <tr>
                {['Name', 'Email', 'Role', 'Last sign-in', 'Status'].map((heading) => (
                  <th key={heading} className="px-4 py-2 font-medium">
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {state.users.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-devr-elements-textTertiary">
                    No one has signed up on {env === 'dev' ? 'Dev' : 'Prod'} yet.
                  </td>
                </tr>
              )}
              {state.users.map((person) => (
                <tr
                  key={person.id}
                  className="border-t border-devr-elements-borderColor text-devr-elements-textPrimary"
                >
                  <td className="px-4 py-2">{person.name}</td>
                  <td className="px-4 py-2 text-devr-elements-textSecondary">{person.email}</td>
                  <td className="px-4 py-2">{person.role}</td>
                  <td className="px-4 py-2 text-devr-elements-textSecondary">
                    {person.lastLoginAt ? <LocalDateTime value={person.lastLoginAt} /> : 'Never'}
                  </td>
                  <td className="px-4 py-2">{person.disabled ? 'Disabled' : 'Active'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!loadError && records && collection !== null && (
          <RecordsTable records={records} onPage={(next) => setOffset(next)} />
        )}
      </div>
    </div>
  );
}

function RecordsTable({
  records,
  onPage,
}: {
  records: NonNullable<AdminState['records']>;
  onPage: (offset: number) => void;
}) {
  const columns = Array.from(new Set(records.items.flatMap((item) => Object.keys(item.data)))).slice(0, 8);
  const pageSize = records.items.length || 1;

  return (
    <>
      <table className="w-full text-left text-[12.5px]">
        <thead className="sticky top-0 bg-devr-elements-background-depth-2 text-devr-elements-textTertiary">
          <tr>
            {columns.map((column) => (
              <th key={column} className="px-4 py-2 font-medium">
                {column}
              </th>
            ))}
            <th className="px-4 py-2 font-medium">Updated</th>
          </tr>
        </thead>
        <tbody>
          {records.items.length === 0 && (
            <tr>
              <td colSpan={columns.length + 1} className="px-4 py-8 text-center text-devr-elements-textTertiary">
                No records yet.
              </td>
            </tr>
          )}
          {records.items.map((item) => (
            <tr key={item.id} className="border-t border-devr-elements-borderColor text-devr-elements-textPrimary">
              {columns.map((column) => (
                <td key={column} className="max-w-[220px] truncate px-4 py-2" title={cellText(item.data[column])}>
                  {cellText(item.data[column])}
                </td>
              ))}
              <td className="whitespace-nowrap px-4 py-2 text-devr-elements-textSecondary">
                <LocalDateTime value={item.updatedAt} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {records.total > records.items.length && (
        <div className="flex items-center justify-between border-t border-devr-elements-borderColor px-4 py-2 text-[12px] text-devr-elements-textSecondary">
          <span>
            {records.offset + 1}–{records.offset + records.items.length} of {records.total}
          </span>
          <span className="flex gap-2">
            <button
              type="button"
              disabled={records.offset === 0}
              onClick={() => onPage(Math.max(0, records.offset - pageSize))}
              className="bg-transparent disabled:opacity-40"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={records.offset + records.items.length >= records.total}
              onClick={() => onPage(records.offset + pageSize)}
              className="bg-transparent disabled:opacity-40"
            >
              Next
            </button>
          </span>
        </div>
      )}
    </>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="border-b border-devr-elements-borderColor px-6 py-5">
      <h3 className="text-[14px] font-semibold text-devr-elements-textPrimary">{title}</h3>
      {hint && <p className="mt-0.5 text-[12.5px] text-devr-elements-textSecondary">{hint}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** A choice someone who may only view the project can read but not change. */
function ReadOnlyNames({ names, none }: { names: string[]; none: string }) {
  return <p className="text-[13px] text-devr-elements-textSecondary">{names.length > 0 ? names.join(', ') : none}</p>;
}

/** Attached skills as chips, plus search to add more; works for any number of skills. */
function SkillPicker({
  skills,
  selected,
  onChange,
}: {
  skills: { id: string; name: string; description: string; tags: string[] }[];
  selected: string[];
  onChange: (skillIds: string[]) => void;
}) {
  const [search, setSearch] = useState('');
  const chosen = new Set(selected);
  const attached = skills.filter((item) => chosen.has(item.id));
  const term = search.trim().toLowerCase();

  // Up to 20 unattached skills whose name, description or a tag contains the term.
  const fits = (item: (typeof skills)[number]) =>
    [item.name.toLowerCase(), item.description.toLowerCase(), ...item.tags].some((text) => text.includes(term));

  const matches = term ? skills.filter((item) => !chosen.has(item.id) && fits(item)).slice(0, 20) : [];

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap gap-1.5">
        {attached.map((item) => (
          <button
            key={item.id}
            type="button"
            title="Remove from this project"
            onClick={() => onChange(selected.filter((id) => id !== item.id))}
            className="inline-flex items-center gap-1 rounded-full border border-transparent bg-accent-500 px-3 py-1 text-[12.5px] text-onaccent"
          >
            {item.name}
            <span className="i-ph:x text-[11px]" />
          </button>
        ))}
        {attached.length === 0 && (
          <span className="text-[12.5px] text-devr-elements-textTertiary">
            None attached. {skills.length ? `Search ${skills.length} skills below.` : 'No skills yet.'}
          </span>
        )}
      </div>
      {skills.length > 0 && (
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search skills to attach"
          aria-label="Search skills to attach"
          className="w-full max-w-[420px] rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-3 py-2 text-[13px] text-devr-elements-textPrimary outline-none"
        />
      )}
      {matches.length > 0 && (
        <ul className="max-w-[420px] divide-y divide-devr-elements-borderColor rounded-[10px] border border-devr-elements-borderColor">
          {matches.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                disabled={selected.length >= MAX_PROJECT_SKILLS}
                onClick={() => {
                  onChange([...selected, item.id]);
                  setSearch('');
                }}
                className="flex w-full flex-col bg-transparent px-3 py-2 text-left hover:bg-devr-elements-background-depth-2 disabled:opacity-50"
              >
                <span className="text-[13px] font-medium text-devr-elements-textPrimary">{item.name}</span>
                <span className="truncate text-[12px] text-devr-elements-textTertiary">{item.description}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <a
        href="/hub?tab=skills&import=skills"
        className="inline-block text-[12.5px] text-devr-elements-textSecondary underline-offset-2 hover:underline"
      >
        Import skills from files, a ZIP or GitHub
      </a>
    </div>
  );
}

export function SettingsPanel() {
  const project = useStore(chatId);
  const items = useStore(libraryItems);
  const selection = useStore(projectSelection);
  const brief = useStore(buildBriefStore);
  const info = useAppInfo(project);
  const canEdit = useCanEdit();

  // Where the platform runs AI (Devr Cloud), Devr picks the model: nothing about it to show.
  const platformPicksModel = useTeamDefaults()?.platformKeysOnly === true;

  useEffect(() => {
    void loadLibrary(project ?? null);
  }, [project]);

  const designs = (items ?? []).filter((item) => item.kind === 'design');
  const skills = (items ?? []).filter((item) => item.kind === 'skill');
  const teamDefault = designs.find((item) => item.isDefault);
  const app = info && info !== 'none' ? info : null;

  const save = (next: typeof selection) => void saveProjectSelection(project, next);

  return (
    <div className="h-full overflow-y-auto bg-devr-elements-background-depth-1">
      <Section
        title="Project memory"
        hint={
          canEdit
            ? 'devr.md: the goal, decisions and task list. Devr reads it on every request and keeps it up to date; edit it any time.'
            : 'devr.md: the goal, decisions and task list.'
        }
      >
        <MemorySection />
      </Section>

      {canEdit ? null : (
        <Section title="Design system">
          <ReadOnlyNames
            names={designs.filter((item) => item.id === selection.designId).map((item) => item.name)}
            none="None chosen."
          />
        </Section>
      )}

      {canEdit ? null : (
        <Section title="Skills" hint="Always used in this project.">
          <ReadOnlyNames
            names={skills.filter((item) => selection.skillIds.includes(item.id)).map((item) => item.name)}
            none="None attached."
          />
        </Section>
      )}

      {canEdit ? (
        <>
          <Section
            title="Design system"
            hint="Optional. Pick one and every screen follows it, or leave it off and describe the look you want in the chat."
          >
            <select
              value={selection.designId ?? ''}
              onChange={(event) => save({ ...selection, designId: event.target.value || null })}
              className="w-full max-w-[420px] rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-3 py-2 text-[13.5px] text-devr-elements-textPrimary"
            >
              <option value="">None: I'll describe the look in the chat</option>
              {designs.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                  {item === teamDefault ? ' (recommended)' : ''}
                </option>
              ))}
            </select>
          </Section>

          <Section
            title="Skills"
            hint="Always used in this project. Devr also adds matching skills to each request on its own."
          >
            <SkillPicker
              skills={skills}
              selected={selection.skillIds}
              onChange={(skillIds) => save({ ...selection, skillIds })}
            />
          </Section>

          <Section title="Stack" hint="Used for new builds in this browser.">
            <div className="flex flex-wrap gap-1.5">
              {STACKS.map((stack) => (
                <button
                  key={stack.id}
                  type="button"
                  title={stack.hint}
                  onClick={() => setBuildBrief({ stack: stack.id })}
                  className={stackChip(brief.stack === stack.id)}
                >
                  <span className={stack.icon} />
                  {stack.label}
                </button>
              ))}
            </div>
            <p className="mt-3 text-[12.5px] text-devr-elements-textSecondary">
              Every build is a complete, working app: real pages, working buttons and forms, realistic data, sign-in and
              roles, and empty and error states.
            </p>
          </Section>
        </>
      ) : null}

      {platformPicksModel || !canEdit ? null : (
        <Section
          title="Model"
          hint="Auto picks the model and how hard it thinks for each request. Change it from the Auto button under the chat box."
        >
          <span className="text-[13px] text-devr-elements-textSecondary">
            Quick edits and questions use a fast model; plans and new features use a deeper one.
          </span>
        </Section>
      )}

      <Section
        title="Secrets"
        hint="Keys your app needs, such as Stripe or email. Saved encrypted, never shown again, and used only by the app host, never in the browser or by the AI."
      >
        <SecretsSection project={project} />
      </Section>

      <Section title="Published app">
        {!app?.app ? (
          <p className="text-[13px] text-devr-elements-textSecondary">
            Not published yet.{canEdit ? ' Use Publish at the top right.' : ''}
          </p>
        ) : (
          <div className="space-y-1.5 text-[13px]">
            {(['prod', 'dev'] as const).map((env) => {
              const entry = app.envs[env];

              return (
                <div key={env} className="flex items-center gap-3">
                  <span className="w-10 text-[11px] font-semibold uppercase text-devr-elements-textTertiary">
                    {env}
                  </span>
                  {entry?.url ? (
                    <a
                      href={entry.url}
                      target="_blank"
                      rel="noreferrer"
                      className="truncate text-devr-elements-textPrimary underline-offset-2 hover:underline"
                    >
                      {entry.url}
                    </a>
                  ) : (
                    <span className="text-devr-elements-textTertiary">Not deployed</span>
                  )}
                  {entry && <span className="text-devr-elements-textTertiary">#{entry.number}</span>}
                </div>
              );
            })}
            <p className="pt-1 text-devr-elements-textSecondary">
              Built-in backend: {app.backend.configured ? 'on (sign-in and data)' : 'off'}
            </p>
          </div>
        )}
      </Section>
    </div>
  );
}
