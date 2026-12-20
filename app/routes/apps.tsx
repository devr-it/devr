import { redirect, useLoaderData } from 'react-router';
import type { LoaderFunctionArgs, MetaFunction } from 'react-router';
import { StatusPill } from '~/components/publish/InfraParts';
import { CodeExportStatus } from '~/components/publish/StackParts';
import { StudioEmptyState, studioPrimaryAction, studioSecondaryAction } from '~/components/team/StudioEmptyState';
import { useCloudEdition } from '~/components/team/StudioRail';
import { TimeAgo } from '~/components/ui/TimeAgo';
import { hostingByApp } from '~/lib/.server/hosting/service';
import { infraByApp } from '~/lib/.server/infra/studio';
import { appHostConfigured, listApps } from '~/lib/.server/team/apps';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { classNames } from '~/utils/classNames';

export const meta: MetaFunction = () => [{ title: 'Apps · Devr' }];

export async function loader({ context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  const user = context.teamUser;

  if (!user) {
    return redirect('/login?next=/apps');
  }

  const { apps, hosting, stacks } = await withSql(env, async (sql) => {
    const list = await listApps(sql, env, user);

    // Apps with their own hosting show its status and live address (statuses and URLs only).
    return {
      apps: list,
      hosting: await infraByApp(
        sql,
        list.map((app) => app.id),
      ),

      // Where each app runs, and its code on GitHub when it goes there.
      stacks: await hostingByApp(sql, env, list),
    };
  });

  return { apps, hosting, stacks, hostConfigured: appHostConfigured(env) };
}

const TILE_COLORS = [
  'from-[#48484A] to-[#0B0B0D]',
  'from-[#3A3A3C] to-[#111113]',
  'from-[#636366] to-[#1C1C1E]',
  'from-[#2C2C2E] to-[#000000]',
  'from-[#545458] to-[#18181B]',
];

function tile(id: string) {
  let hash = 0;

  for (const char of id) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }

  return TILE_COLORS[hash % TILE_COLORS.length];
}

function EnvLink({
  label,
  env,
}: {
  label: string;
  env: { number: number; updatedAt: string; url: string | null } | null;
}) {
  if (!env) {
    return (
      <div className="flex items-center gap-2 text-[12.5px] text-devr-elements-textTertiary">
        <span className="w-9 text-[11px] font-semibold uppercase">{label}</span>
        {label === 'Prod' ? 'Not live yet' : 'Not published'}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-2 text-[12.5px]">
      <span
        className={classNames(
          'w-9 text-[11px] font-semibold uppercase',
          label === 'Prod' ? 'text-green-600 dark:text-green-400' : 'text-accent-600 dark:text-accent-400',
        )}
      >
        {label}
      </span>
      {env.url ? (
        <a
          href={env.url}
          target="_blank"
          rel="noreferrer"
          className="min-w-0 truncate text-devr-elements-textPrimary hover:underline"
        >
          {env.url.replace(/^https?:\/\//, '')}
        </a>
      ) : (
        <span className="text-devr-elements-textTertiary">link unavailable</span>
      )}
      <span className="ml-auto shrink-0 text-devr-elements-textTertiary">
        #{env.number} · <TimeAgo value={env.updatedAt} />
      </span>
    </div>
  );
}

export default function AppsPage() {
  const { apps, hosting, stacks, hostConfigured } = useLoaderData<typeof loader>();
  const cloud = useCloudEdition();
  const live = apps.filter((app) => app.prod || hosting[app.id]?.status === 'live').length;

  return (
    <div className="min-h-screen bg-devr-elements-background-depth-2">
      <main className="sy-page mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[34px] font-bold tracking-[-0.025em] text-devr-elements-textPrimary">Apps</h1>
            <p className="mt-1 text-[15px] text-devr-elements-textSecondary">
              {apps.length === 0
                ? 'Apps your team publishes appear here with their Dev and Prod links.'
                : `${apps.length} published app${apps.length === 1 ? '' : 's'} · ${live} live on Prod`}
            </p>
          </div>
          <a
            href="/"
            className="inline-flex h-10 items-center gap-1.5 rounded-[12px] bg-accent-500 px-4 text-[14px] font-medium text-onaccent shadow-[var(--studio-shadow-sm)] transition-colors hover:bg-accent-600"
          >
            <span className="i-ph:plus-bold" /> Build a new app
          </a>
        </div>

        {!hostConfigured ? (
          <div
            role="note"
            className="mt-6 flex items-start gap-2.5 rounded-[14px] border border-amber-500/20 bg-amber-500/8 px-3.5 py-3 text-[13px] leading-relaxed text-amber-800 dark:text-amber-200"
          >
            <span aria-hidden="true" className="i-ph:link-break mt-0.5 shrink-0 text-[16px]" />
            <span>
              {cloud ? (
                'Links to your apps can’t be shown right now. Your apps and their versions are safe.'
              ) : (
                <>
                  App links are not ready yet: this server has no web address for published apps. An admin sets it with{' '}
                  <code className="rounded bg-amber-500/10 px-1 font-mono text-[12px]">APP_HOST_DOMAIN</code> (each app
                  its own address) or{' '}
                  <code className="rounded bg-amber-500/10 px-1 font-mono text-[12px]">APP_HOST_URL</code>.
                </>
              )}
            </span>
          </div>
        ) : null}

        {apps.length === 0 ? (
          <StudioEmptyState
            icon="i-ph:rocket-launch"
            title="Nothing published yet"
            actions={
              <>
                <a href="/projects" className={studioPrimaryAction}>
                  Open a project
                </a>
                <a href="/" className={studioSecondaryAction}>
                  Build a new app
                </a>
              </>
            }
          >
            Open a project and press <strong className="font-medium text-devr-elements-textPrimary">Publish</strong> in
            the top right. It gets its own link, sign-in and data, and shows up here.
          </StudioEmptyState>
        ) : (
          <div className="mt-8 grid gap-4 md:grid-cols-2">
            {apps.map((app, index) => (
              <article
                key={app.id}
                style={{ ['--sy-i' as string]: index }}
                className="sy-enter flex flex-col rounded-[18px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-5 transition-shadow hover:shadow-[var(--studio-shadow-md)]"
              >
                <div className="flex items-start gap-3">
                  <span
                    className={classNames(
                      'flex h-11 w-11 shrink-0 items-center justify-center rounded-[13px] bg-gradient-to-br text-[17px] font-semibold text-white',
                      tile(app.id),
                    )}
                  >
                    {app.name.trim()[0]?.toUpperCase() ?? 'A'}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h2 className="truncate text-[16px] font-semibold tracking-[-0.01em] text-devr-elements-textPrimary">
                        {app.name}
                      </h2>
                      {app.prod || hosting[app.id]?.status === 'live' ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-green-500/12 px-2 py-0.5 text-[10.5px] font-semibold text-green-700 dark:text-green-400">
                          <span className="h-1.5 w-1.5 rounded-full bg-green-500" /> Live
                        </span>
                      ) : (
                        <span className="rounded-full bg-accent-500/10 px-2 py-0.5 text-[10.5px] font-semibold text-accent-700 dark:text-accent-300">
                          Dev only
                        </span>
                      )}
                    </div>
                    <p className="text-[12px] text-devr-elements-textTertiary">
                      {stacks[app.id] ? `${stacks[app.id].runsOn} · ` : ''}/{app.slug} · {app.releases} release
                      {app.releases === 1 ? '' : 's'}
                      {app.createdBy ? ` · by ${app.createdBy}` : ''}
                    </p>
                  </div>
                </div>
                <div className="mt-4 space-y-2 rounded-[12px] bg-devr-elements-background-depth-2 px-3 py-2.5">
                  {hosting[app.id] ? (
                    <div className="flex min-w-0 items-center gap-2 text-[12.5px]">
                      <span className="w-12 shrink-0 text-[11px] font-semibold uppercase text-devr-elements-textTertiary">
                        Server
                      </span>
                      <StatusPill
                        tone={
                          hosting[app.id].status === 'live'
                            ? hosting[app.id].deploy.tone
                            : hosting[app.id].status === 'needs_attention'
                              ? 'bad'
                              : hosting[app.id].status === 'archived'
                                ? 'idle'
                                : 'busy'
                        }
                        label={
                          hosting[app.id].status === 'live'
                            ? hosting[app.id].deploy.label
                            : hosting[app.id].status === 'needs_attention'
                              ? 'Needs attention'
                              : hosting[app.id].status === 'archived'
                                ? 'Archived'
                                : 'Setting up'
                        }
                      />
                      {hosting[app.id].liveUrl ? (
                        <a
                          href={hosting[app.id].liveUrl!}
                          target="_blank"
                          rel="noreferrer"
                          className="min-w-0 truncate text-devr-elements-textPrimary hover:text-accent-600 dark:hover:text-accent-400"
                        >
                          {hosting[app.id].liveUrl!.replace(/^https?:\/\//, '')}
                        </a>
                      ) : null}
                    </div>
                  ) : null}
                  <EnvLink label="Prod" env={app.prod} />
                  <EnvLink label="Dev" env={app.dev} />
                  {stacks[app.id]?.github ? (
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="w-9 shrink-0 text-[11px] font-semibold uppercase text-devr-elements-textTertiary">
                        Code
                      </span>
                      <CodeExportStatus summary={stacks[app.id].github!} compact />
                    </div>
                  ) : stacks[app.id]?.codeWhere ? (
                    <div className="flex min-w-0 items-center gap-2 text-[12.5px] text-devr-elements-textTertiary">
                      <span className="w-9 shrink-0 text-[11px] font-semibold uppercase">Code</span>
                      <span className="truncate">Goes to {stacks[app.id].codeWhere} on the next publish</span>
                    </div>
                  ) : null}
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  <a
                    href={`/chat/${encodeURIComponent(app.projectRef)}`}
                    className="inline-flex h-8 items-center gap-1.5 rounded-full border border-devr-elements-borderColor px-3 text-[12.5px] font-medium text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2"
                  >
                    <span className="i-ph:code" /> Open project
                  </a>
                  <a
                    href={`/apps/${app.slug}`}
                    className="inline-flex h-8 items-center gap-1.5 rounded-full border border-devr-elements-borderColor px-3 text-[12.5px] font-medium text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2"
                  >
                    <span className="i-ph:users-three" /> Users & data
                  </a>
                  {hosting[app.id]?.liveUrl || app.prod?.url ? (
                    <a
                      href={hosting[app.id]?.liveUrl ?? app.prod!.url!}
                      target="_blank"
                      rel="noreferrer"
                      className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-full bg-accent-500 px-3 text-[12.5px] font-medium text-onaccent hover:bg-accent-600"
                    >
                      Open app <span className="i-ph:arrow-up-right" />
                    </a>
                  ) : null}
                </div>
              </article>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
