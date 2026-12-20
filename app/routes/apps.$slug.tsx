import { useEffect, useState, type FormEvent } from 'react';
import { data, Form, redirect, useActionData, useLoaderData, useNavigation, useSearchParams } from 'react-router';
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { toast } from 'react-toastify';
import { HostingCard } from '~/components/publish/HostingCard';
import { AppPeople } from '~/components/team/AppPeople';
import { BackupsCard } from '~/components/team/BackupsCard';
import { inputClass } from '~/components/team/TeamShell';
import { confirmAction } from '~/components/ui/ConfirmHost';
import { TimeAgo } from '~/components/ui/TimeAgo';
import { emailConfigured, mailContext } from '~/lib/.server/email';
import { getAppAdmin, runAppAdminAction } from '~/lib/.server/team/app-admin';
import { getAppBackups, restoreAppBackup } from '~/lib/.server/team/app-backups';
import { getInvites, INVITE_INTENTS, runInviteAction } from '~/lib/.server/team/app-invites';
import { AppError, appUrl } from '~/lib/.server/team/apps';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { editionName } from '~/lib/edition';
import { classNames } from '~/utils/classNames';

export const meta: MetaFunction = () => [{ title: 'Users & data · Devr' }];

export async function loader({ request, params, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  const user = context.teamUser;

  if (!user) {
    return redirect(`/login?next=${encodeURIComponent(new URL(request.url).pathname)}`);
  }

  const wanted = new URL(request.url).searchParams;
  const envName = wanted.get('env');

  try {
    const { state, people, backups } = await withSql(env, async (sql) => ({
      state: await getAppAdmin(
        sql,
        user,
        params.slug,
        envName,
        wanted.get('collection'),
        Number(wanted.get('offset')) || 0,
        String(env.APP_FILES_QUOTA_MB ?? ''),
      ),
      people: await getInvites(sql, user, params.slug, envName),
      backups: await getAppBackups(sql, user, params.slug),
    }));

    return {
      state,
      people,
      backups,
      emailReady: emailConfigured(env as Record<string, unknown>),
      liveUrl: appUrl(env, state.app.slug, state.env),
    };
  } catch (error) {
    if (error instanceof AppError && error.status === 404) {
      throw data('App not found', { status: 404 });
    }

    // Prod's users and data are for those who may manage Prod.
    if (error instanceof AppError && error.status === 403) {
      throw data(error.message, { status: 403 });
    }

    throw error;
  }
}

export async function action({ request, params, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!user) {
    return data({ error: 'Sign in required.' }, { status: 401 });
  }

  const form = Object.fromEntries(await request.formData());
  const appEnv = new URL(request.url).searchParams.get('env');

  try {
    if (typeof form.intent === 'string' && INVITE_INTENTS.has(form.intent)) {
      const slug = params.slug ?? '';
      const appEnvName = appEnv === 'prod' ? 'prod' : 'dev';

      return await withSql(env, (sql) =>
        runInviteAction(sql, user, slug, appEnvName, form, {
          appAddress: appUrl(env, slug, appEnvName),
          cloud: editionName(env) === 'cloud',
          mail: mailContext(context),
          meta: requestMeta(request),
        }),
      );
    }

    if (form.intent === 'restore-backup') {
      const restored = await withSql(env, (sql) =>
        restoreAppBackup(sql, user, params.slug, form.backupId, requestMeta(request)),
      );
      const parts = [
        `Prod data restored: ${restored.users} ${restored.users === 1 ? 'person' : 'people'}, ${restored.records} ${restored.records === 1 ? 'record' : 'records'}.`,
        restored.missingFiles > 0
          ? `${restored.missingFiles} ${restored.missingFiles === 1 ? 'file was' : 'files were'} deleted since and can’t come back.`
          : '',
        'The data from just before is kept as a backup.',
      ];

      return { notice: parts.filter(Boolean).join(' ') };
    }

    const notice = await withSql(env, (sql) =>
      runAppAdminAction(sql, user, params.slug, appEnv, form, requestMeta(request)),
    );

    return { notice };
  } catch (error) {
    if (error instanceof AppError) {
      return data({ error: error.message }, { status: error.status });
    }

    throw error;
  }
}

const RULE_TEXT: Record<string, string> = {
  public: 'anyone (even signed out)',
  users: 'any signed-in user',
  owner: 'the record’s creator',
};

/** 512 B, 14 KB, 3.2 MB, 48 MB: one decimal for small megabyte counts only. */
function formatBytes(bytes: number) {
  const kb = 1024;
  const mb = kb * kb;

  if (bytes >= mb) {
    return `${(bytes / mb).toFixed(bytes < 10 * mb ? 1 : 0)} MB`;
  }

  return bytes >= kb ? `${Math.round(bytes / kb)} KB` : `${bytes} B`;
}

/** Who a rule lets in, in words; `owner` can be replaced by the collection's own owner wording. */
function describeRule(entries: string[], owner?: string) {
  const who = entries.map((entry) => (entry === 'owner' && owner ? owner : (RULE_TEXT[entry] ?? entry)));
  return who.length ? who.join(', ') : 'nobody';
}

/** A record field as table text: objects as JSON, missing values as nothing. */
function cell(value: unknown) {
  if (value == null) {
    return '';
  }

  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/**
 * Submit handler for destructive forms: the first submit asks in the app's
 * dialog, and only a yes sends the form for real.
 */
function askFirst(description: string) {
  return (event: FormEvent<HTMLFormElement>) => {
    const form = event.currentTarget;

    if (form.dataset.confirmed === 'yes') {
      delete form.dataset.confirmed;
      return;
    }

    event.preventDefault();
    void confirmAction({ title: 'Delete this?', description, destructive: true }).then((yes) => {
      if (yes) {
        form.dataset.confirmed = 'yes';
        form.requestSubmit();
      }
    });
  };
}

/** Both password boxes set a new password for an app user: same field, same rules. */
const NEW_PASSWORD = {
  name: 'password',
  type: 'password',
  minLength: 8,
  required: true,
  autoComplete: 'new-password',
} as const;

/* Selected and resting looks for the page's three kinds of switch. */
const envSwitch = (on: boolean) =>
  classNames(
    'h-8 rounded-[8px] px-4 text-[13px]',
    on
      ? 'bg-devr-elements-background-depth-1 font-medium text-devr-elements-textPrimary shadow-sm'
      : 'bg-transparent text-devr-elements-textSecondary',
  );
const tabSwitch = (on: boolean) =>
  classNames(
    '-mb-px border-b-2 bg-transparent px-3 py-2 text-[13.5px]',
    on
      ? 'border-accent-500 font-medium text-devr-elements-textPrimary'
      : 'border-transparent text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
  );
const collectionSwitch = (on: boolean) =>
  classNames(
    'flex w-full items-center justify-between rounded-[10px] px-3 py-2 text-left text-[13.5px]',
    on
      ? 'bg-accent-500/10 font-medium text-accent-700 dark:text-accent-300'
      : 'bg-transparent text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-3',
  );

const smallButton =
  'inline-flex h-7 items-center rounded-full border border-devr-elements-borderColor bg-transparent px-2.5 text-[12px] text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2 disabled:opacity-50';

export default function AppAdminPage() {
  const { state, people, backups, emailReady, liveUrl } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const [addWithPassword, setAddWithPassword] = useState(false);

  // Results show as toasts; an invite link that wasn't emailed also stays on the page to copy.
  useEffect(() => {
    if (result && 'error' in result) {
      toast.error(result.error);
    } else if (result && 'notice' in result) {
      toast.success(result.notice);
    }
  }, [result]);

  const navigation = useNavigation();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'users';
  const [passwordFor, setPasswordFor] = useState<string | null>(null);
  const busy = navigation.state !== 'idle';
  const roles = state.config?.roles ?? [];
  const query = `?env=${state.env}`;

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);

    if (value === null) {
      next.delete(key);
    } else {
      next.set(key, value);
    }

    if (key !== 'offset') {
      next.delete('offset');
    }

    setParams(next);
  };

  const fieldNames = state.records
    ? [
        ...new Set([
          ...Object.keys(state.config?.collections?.[state.records.collection]?.fields ?? {}),
          ...state.records.items.flatMap((item) => Object.keys(item.data)),
        ]),
      ].slice(0, 8)
    : [];

  return (
    <div className="min-h-screen bg-devr-elements-background-depth-2">
      <main className="sy-page mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
        <a
          href="/apps"
          className="inline-flex items-center gap-1 text-[13px] text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
        >
          <span className="i-ph:caret-left" /> Apps
        </a>
        <div className="mt-2 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[30px] font-bold tracking-[-0.025em] text-devr-elements-textPrimary">
              {state.app.name}
            </h1>
            <p className="mt-1 text-[14px] text-devr-elements-textSecondary">
              Users, roles and data of this app.{' '}
              {state.env === 'dev' ? 'Dev is for testing.' : 'Prod is what your customers use.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {state.canManageProd ? (
              <div className="inline-flex rounded-[10px] bg-devr-elements-background-depth-3 p-0.5">
                {(['dev', 'prod'] as const).map((env) => (
                  <button
                    key={env}
                    type="button"
                    onClick={() => setParam('env', env)}
                    className={envSwitch(state.env === env)}
                  >
                    {env === 'dev' ? 'Dev' : 'Prod'}
                  </button>
                ))}
              </div>
            ) : null}
            {liveUrl ? (
              <a
                href={liveUrl}
                target="_blank"
                rel="noreferrer"
                className={classNames(smallButton, 'h-9 px-3.5 text-[13px]')}
              >
                Open {state.env === 'dev' ? 'Dev' : 'Prod'} <span className="i-ph:arrow-up-right ml-1" />
              </a>
            ) : null}
            <a
              href={`/chat/${encodeURIComponent(state.app.projectRef)}`}
              className={classNames(smallButton, 'h-9 px-3.5 text-[13px]')}
            >
              Open project
            </a>
          </div>
        </div>

        <HostingCard projectRef={state.app.projectRef} />

        <BackupsCard state={backups} action={query} busy={busy} />

        {!state.config ? (
          <div className="mt-10 rounded-[18px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-8 text-center">
            <span className="i-ph:database text-[32px] text-devr-elements-textTertiary" />
            <p className="mt-3 text-[15px] font-medium text-devr-elements-textPrimary">
              {state.env === 'prod' ? 'Prod has no backend yet' : 'This app has no backend yet'}
            </p>
            <p className="mx-auto mt-1 max-w-md text-[13.5px] text-devr-elements-textSecondary">
              {state.env === 'prod'
                ? 'Promote a release that includes studio.backend.json to give Prod its users and data.'
                : 'Ask Devr for sign-in, roles or saved data, for example: “add login with admin and staff roles; staff only see their own orders”.'}
            </p>
          </div>
        ) : (
          <>
            {!state.canManage ? (
              <p className="mt-5 rounded-[12px] bg-amber-500/10 px-3 py-2 text-[13px] text-amber-700 dark:text-amber-300">
                {state.env === 'prod'
                  ? 'You can view Prod. Only the project owner or an admin can change it.'
                  : 'You can view Dev. Only people who can edit the project can change it.'}
              </p>
            ) : null}

            <nav className="mt-6 flex gap-1 border-b border-devr-elements-borderColor">
              {[
                ['users', `People · ${state.users.length}`],
                ['data', 'Data'],
                ['files', `Files · ${state.files.total}`],
                ['rules', 'Roles & rules'],
              ].map(([key, label]) => (
                <button key={key} type="button" onClick={() => setParam('tab', key)} className={tabSwitch(tab === key)}>
                  {label}
                </button>
              ))}
            </nav>

            {tab === 'users' ? (
              <section className="mt-5 space-y-4">
                <AppPeople
                  invites={people.invites}
                  roles={roles}
                  canInvite={people.canInvite}
                  emailReady={emailReady}
                  env={state.env}
                  action={query}
                  busy={busy}
                  link={result && 'link' in result ? result.link : undefined}
                  linkFor={result && 'linkFor' in result ? result.linkFor : undefined}
                  done={result && 'notice' in result ? result : undefined}
                />
                {state.canManage ? (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      aria-expanded={addWithPassword}
                      onClick={() => setAddWithPassword((value) => !value)}
                      className="inline-flex items-center gap-1 bg-transparent text-[12.5px] text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
                    >
                      <span className={addWithPassword ? 'i-ph:caret-up' : 'i-ph:caret-down'} aria-hidden />
                      Add someone with a password instead
                    </button>
                  </div>
                ) : null}
                {state.canManage && addWithPassword ? (
                  <Form
                    method="post"
                    action={query}
                    className="flex flex-wrap items-end gap-2 rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-4"
                  >
                    <input type="hidden" name="intent" value="create-user" />
                    <label className="min-w-48 flex-1">
                      <span className="mb-1 block text-[12px] text-devr-elements-textSecondary">Email</span>
                      <input
                        name="email"
                        type="email"
                        required
                        className={classNames(inputClass, 'h-9 text-[13.5px]')}
                      />
                    </label>
                    <label className="min-w-36 flex-1">
                      <span className="mb-1 block text-[12px] text-devr-elements-textSecondary">Name</span>
                      <input name="name" className={classNames(inputClass, 'h-9 text-[13.5px]')} />
                    </label>
                    <label>
                      <span className="mb-1 block text-[12px] text-devr-elements-textSecondary">Role</span>
                      <select name="role" className={classNames(inputClass, 'h-9 w-36 text-[13.5px]')}>
                        {roles.map((role) => (
                          <option key={role}>{role}</option>
                        ))}
                      </select>
                    </label>
                    <label className="min-w-40">
                      <span className="mb-1 block text-[12px] text-devr-elements-textSecondary">Password</span>
                      <input {...NEW_PASSWORD} className={classNames(inputClass, 'h-9 text-[13.5px]')} />
                    </label>
                    <button
                      type="submit"
                      disabled={busy}
                      className="h-9 rounded-[10px] bg-accent-500 px-4 text-[13px] font-medium text-onaccent hover:bg-accent-600 disabled:opacity-60"
                    >
                      Add user
                    </button>
                  </Form>
                ) : null}

                <div className="overflow-x-auto rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1">
                  <table className="w-full text-left text-[13px]">
                    <thead className="text-[11.5px] uppercase tracking-wide text-devr-elements-textTertiary">
                      <tr className="border-b border-devr-elements-borderColor">
                        <th className="px-4 py-2.5 font-medium">User</th>
                        <th className="px-4 py-2.5 font-medium">Role</th>
                        <th className="px-4 py-2.5 font-medium">Last sign-in</th>
                        <th className="px-4 py-2.5 font-medium" />
                      </tr>
                    </thead>
                    <tbody>
                      {state.users.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="px-4 py-8 text-center text-devr-elements-textTertiary">
                            No users yet. The first person to sign up in the app
                            {state.config.signup?.firstUserRole
                              ? ` becomes ${state.config.signup.firstUserRole}`
                              : ' gets the sign-up role'}
                            .
                          </td>
                        </tr>
                      ) : (
                        state.users.map((appUser) => (
                          <tr key={appUser.id} className="border-b border-devr-elements-borderColor last:border-0">
                            <td className="px-4 py-2.5">
                              <span className="block font-medium text-devr-elements-textPrimary">
                                {appUser.name || appUser.email}
                                {appUser.viaDevr ? (
                                  <span className="ml-2 rounded-full bg-devr-elements-background-depth-3 px-2 py-0.5 text-[10.5px] font-semibold text-devr-elements-textSecondary">
                                    Devr
                                  </span>
                                ) : null}
                                {appUser.disabled ? (
                                  <span className="ml-2 rounded-full bg-red-500/10 px-2 py-0.5 text-[10.5px] font-semibold text-red-600">
                                    Disabled
                                  </span>
                                ) : null}
                              </span>
                              <span className="text-[12px] text-devr-elements-textTertiary">{appUser.email}</span>
                            </td>
                            <td className="px-4 py-2.5">
                              <Form method="post" action={query}>
                                <input type="hidden" name="intent" value="set-role" />
                                <input type="hidden" name="id" value={appUser.id} />
                                <select
                                  name="role"
                                  defaultValue={appUser.role}
                                  disabled={!state.canManage || busy}
                                  onChange={(event) => event.currentTarget.form?.requestSubmit()}
                                  className="h-8 rounded-[8px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-2 text-[13px] text-devr-elements-textPrimary"
                                >
                                  {[...new Set([...roles, appUser.role])].map((role) => (
                                    <option key={role}>{role}</option>
                                  ))}
                                </select>
                              </Form>
                            </td>
                            <td className="px-4 py-2.5 text-devr-elements-textSecondary">
                              <TimeAgo value={appUser.lastLoginAt} dateAfterHours={24} />
                            </td>
                            <td className="px-4 py-2.5">
                              {state.canManage ? (
                                <div className="flex flex-wrap justify-end gap-1.5">
                                  {passwordFor === appUser.id ? (
                                    <Form
                                      method="post"
                                      action={query}
                                      className="flex gap-1.5"
                                      onSubmit={() => setPasswordFor(null)}
                                    >
                                      <input type="hidden" name="intent" value="set-password" />
                                      <input type="hidden" name="id" value={appUser.id} />
                                      <input
                                        {...NEW_PASSWORD}
                                        placeholder="New password"
                                        className="h-7 w-36 rounded-[8px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-2 text-[12px]"
                                      />
                                      <button type="submit" className={smallButton}>
                                        Set
                                      </button>
                                    </Form>
                                  ) : (
                                    <button
                                      type="button"
                                      className={smallButton}
                                      onClick={() => setPasswordFor(appUser.id)}
                                    >
                                      Reset password
                                    </button>
                                  )}
                                  <Form method="post" action={query}>
                                    <input type="hidden" name="intent" value="toggle-user" />
                                    <input type="hidden" name="id" value={appUser.id} />
                                    <button type="submit" disabled={busy} className={smallButton}>
                                      {appUser.disabled ? 'Enable' : 'Disable'}
                                    </button>
                                  </Form>
                                  <Form
                                    method="post"
                                    action={query}
                                    onSubmit={askFirst(`Delete ${appUser.email}? This cannot be undone.`)}
                                  >
                                    <input type="hidden" name="intent" value="delete-user" />
                                    <input type="hidden" name="id" value={appUser.id} />
                                    <button
                                      type="submit"
                                      disabled={busy}
                                      className={classNames(smallButton, 'text-red-600')}
                                    >
                                      Delete
                                    </button>
                                  </Form>
                                </div>
                              ) : null}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : null}

            {tab === 'data' ? (
              <section className="mt-5 grid gap-4 md:grid-cols-[220px_1fr]">
                <ul className="space-y-1">
                  {state.collections.map((collection) => (
                    <li key={collection.name}>
                      <button
                        type="button"
                        onClick={() => setParam('collection', collection.name)}
                        className={collectionSwitch(state.records?.collection === collection.name)}
                      >
                        {collection.name}
                        <span className="text-[12px] text-devr-elements-textTertiary">{collection.count}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="min-w-0 overflow-x-auto rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1">
                  {state.records && state.records.items.length > 0 ? (
                    <>
                      <table className="w-full text-left text-[12.5px]">
                        <thead className="text-[11px] uppercase tracking-wide text-devr-elements-textTertiary">
                          <tr className="border-b border-devr-elements-borderColor">
                            {fieldNames.map((field) => (
                              <th key={field} className="whitespace-nowrap px-3 py-2 font-medium">
                                {field}
                              </th>
                            ))}
                            <th className="px-3 py-2 font-medium">Owner</th>
                            <th className="px-3 py-2 font-medium">Created</th>
                            <th />
                          </tr>
                        </thead>
                        <tbody>
                          {state.records.items.map((item) => (
                            <tr key={item.id} className="border-b border-devr-elements-borderColor last:border-0">
                              {fieldNames.map((field) => (
                                <td
                                  key={field}
                                  className="max-w-56 truncate px-3 py-2 text-devr-elements-textPrimary"
                                  title={cell(item.data[field])}
                                >
                                  {cell(item.data[field])}
                                </td>
                              ))}
                              <td className="whitespace-nowrap px-3 py-2 text-devr-elements-textSecondary">
                                {item.owner ?? '—'}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2 text-devr-elements-textSecondary">
                                <TimeAgo value={item.createdAt} dateAfterHours={24} />
                              </td>
                              <td className="px-3 py-2 text-right">
                                {state.canManage ? (
                                  <Form
                                    method="post"
                                    action={query}
                                    onSubmit={askFirst('Delete this record? This cannot be undone.')}
                                  >
                                    <input type="hidden" name="intent" value="delete-record" />
                                    <input type="hidden" name="id" value={item.id} />
                                    <button
                                      type="submit"
                                      aria-label="Delete record"
                                      className="bg-transparent text-devr-elements-textTertiary hover:text-red-600"
                                    >
                                      <span className="i-ph:trash" />
                                    </button>
                                  </Form>
                                ) : null}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {state.records.total > 50 ? (
                        <div className="flex items-center justify-between border-t border-devr-elements-borderColor px-3 py-2 text-[12px] text-devr-elements-textSecondary">
                          {state.records.offset + 1}–{Math.min(state.records.offset + 50, state.records.total)} of{' '}
                          {state.records.total}
                          <span className="flex gap-1.5">
                            <button
                              type="button"
                              disabled={state.records.offset === 0}
                              onClick={() => setParam('offset', String(Math.max(0, state.records!.offset - 50)))}
                              className={smallButton}
                            >
                              Previous
                            </button>
                            <button
                              type="button"
                              disabled={state.records.offset + 50 >= state.records.total}
                              onClick={() => setParam('offset', String(state.records!.offset + 50))}
                              className={smallButton}
                            >
                              Next
                            </button>
                          </span>
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <p className="px-4 py-10 text-center text-[13px] text-devr-elements-textTertiary">
                      No records yet.
                    </p>
                  )}
                </div>
              </section>
            ) : null}

            {tab === 'files' ? (
              <section className="mt-5 space-y-4">
                <div className="rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-4">
                  <div className="flex items-baseline justify-between gap-3 text-[13px]">
                    <span className="text-devr-elements-textPrimary">
                      {formatBytes(state.files.usedBytes)} of {formatBytes(state.files.quotaBytes)} used
                    </span>
                    <span className="text-devr-elements-textTertiary">Dev and Prod together</span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-devr-elements-background-depth-3">
                    <div
                      className="h-full rounded-full bg-accent-500"
                      style={{
                        width: `${Math.min(100, (state.files.usedBytes / state.files.quotaBytes) * 100).toFixed(1)}%`,
                      }}
                    />
                  </div>
                  {state.files.enabled ? null : (
                    <p className="mt-3 text-[13px] text-devr-elements-textSecondary">
                      File storage is off for this app. Ask Devr for uploads (for example “let people attach photos to
                      orders”) and it turns it on in studio.backend.json.
                    </p>
                  )}
                </div>
                <div className="overflow-x-auto rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1">
                  {state.files.items.length === 0 ? (
                    <p className="px-4 py-10 text-center text-[13px] text-devr-elements-textTertiary">No files yet.</p>
                  ) : (
                    <table className="w-full text-left text-[13px]">
                      <thead className="text-[11.5px] uppercase tracking-wide text-devr-elements-textTertiary">
                        <tr className="border-b border-devr-elements-borderColor">
                          <th className="px-4 py-2.5 font-medium">File</th>
                          <th className="px-4 py-2.5 font-medium">Size</th>
                          <th className="px-4 py-2.5 font-medium">Uploaded by</th>
                          <th className="px-4 py-2.5 font-medium">Access</th>
                          <th className="px-4 py-2.5 font-medium">Added</th>
                          <th className="px-4 py-2.5" />
                        </tr>
                      </thead>
                      <tbody>
                        {state.files.items.map((file) => {
                          const href = `/api/app-data?slug=${encodeURIComponent(state.app.slug)}&env=${state.env}&file=${file.id}`;

                          return (
                            <tr key={file.id} className="border-b border-devr-elements-borderColor last:border-0">
                              <td className="px-4 py-2">
                                <a
                                  href={href}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="flex min-w-0 items-center gap-3 text-devr-elements-textPrimary hover:underline"
                                >
                                  {/^image\/(png|jpeg|gif|webp|avif)$/.test(file.type) ? (
                                    <img
                                      src={href}
                                      alt=""
                                      loading="lazy"
                                      className="h-9 w-9 shrink-0 rounded-[8px] border border-devr-elements-borderColor object-cover"
                                    />
                                  ) : (
                                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-devr-elements-background-depth-2 text-devr-elements-textSecondary">
                                      <span
                                        className={file.type === 'application/pdf' ? 'i-ph:file-pdf' : 'i-ph:file'}
                                      />
                                    </span>
                                  )}
                                  <span className="min-w-0">
                                    <span className="block max-w-[280px] truncate">{file.name}</span>
                                    <span className="block text-[11.5px] text-devr-elements-textTertiary">
                                      {file.type}
                                    </span>
                                  </span>
                                </a>
                              </td>
                              <td className="px-4 py-2 text-devr-elements-textSecondary">{formatBytes(file.size)}</td>
                              <td className="px-4 py-2 text-devr-elements-textSecondary">{file.owner ?? '—'}</td>
                              <td className="px-4 py-2 text-devr-elements-textSecondary">
                                {file.public ? 'Anyone with the link' : 'Private'}
                              </td>
                              <td className="px-4 py-2 text-devr-elements-textSecondary">
                                <TimeAgo value={file.createdAt} dateAfterHours={24} />
                              </td>
                              <td className="px-4 py-2 text-right">
                                {state.canManage ? (
                                  <Form
                                    method="post"
                                    action={`${query}&tab=files`}
                                    onSubmit={askFirst(`Delete ${file.name}? This cannot be undone.`)}
                                  >
                                    <input type="hidden" name="intent" value="delete-file" />
                                    <input type="hidden" name="id" value={file.id} />
                                    <button
                                      type="submit"
                                      disabled={busy}
                                      className={classNames(smallButton, 'text-red-600')}
                                    >
                                      Delete
                                    </button>
                                  </Form>
                                ) : null}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
                {state.files.total > state.files.items.length ? (
                  <p className="text-[12.5px] text-devr-elements-textTertiary">
                    Showing the newest {state.files.items.length} of {state.files.total} files.
                  </p>
                ) : null}
              </section>
            ) : null}

            {tab === 'rules' ? (
              <section className="mt-5 space-y-4">
                <div className="rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-4 text-[13.5px]">
                  <p className="text-devr-elements-textPrimary">
                    <strong>Roles:</strong> {state.config.roles.join(', ')}
                  </p>
                  <p className="mt-1 text-devr-elements-textSecondary">
                    Manage users:{' '}
                    {(state.config.admins?.length ? state.config.admins : [state.config.roles[0]]).join(', ')} · Sign-up{' '}
                    {state.config.signup?.enabled === false
                      ? 'closed (admins add users)'
                      : `open, new users get “${state.config.signup?.role ?? state.config.roles.at(-1)}”`}
                    {state.config.signup?.firstUserRole
                      ? ` · first user becomes “${state.config.signup.firstUserRole}”`
                      : ''}
                  </p>
                  <p className="mt-2 text-[12.5px] text-devr-elements-textTertiary">
                    Rules come from studio.backend.json. Ask Devr to change them; Dev updates at once, Prod when you
                    promote.
                  </p>
                </div>
                <div className="overflow-x-auto rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1">
                  <table className="w-full text-left text-[13px]">
                    <thead className="text-[11.5px] uppercase tracking-wide text-devr-elements-textTertiary">
                      <tr className="border-b border-devr-elements-borderColor">
                        <th className="px-4 py-2.5 font-medium">Collection</th>
                        <th className="px-4 py-2.5 font-medium">Who can see</th>
                        <th className="px-4 py-2.5 font-medium">Create</th>
                        <th className="px-4 py-2.5 font-medium">Edit</th>
                        <th className="px-4 py-2.5 font-medium">Delete</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(state.config.collections).map(([name, spec]) => (
                        <tr key={name} className="border-b border-devr-elements-borderColor align-top last:border-0">
                          <td className="px-4 py-2.5">
                            <span className="font-medium text-devr-elements-textPrimary">{name}</span>
                            {spec.fields ? (
                              <span className="block text-[11.5px] text-devr-elements-textTertiary">
                                {Object.keys(spec.fields).join(', ')}
                              </span>
                            ) : null}
                          </td>
                          {(['read', 'create', 'update', 'delete'] as const).map((op) => (
                            <td key={op} className="px-4 py-2.5 text-devr-elements-textSecondary">
                              {describeRule(spec.rules[op])}
                            </td>
                          ))}
                        </tr>
                      ))}
                      {state.config.files ? (
                        <tr className="align-top">
                          <td className="px-4 py-2.5">
                            <span className="font-medium text-devr-elements-textPrimary">Files</span>
                            <span className="block text-[11.5px] text-devr-elements-textTertiary">
                              up to {state.config.files.maxMB} MB
                              {state.config.files.types ? ` · ${state.config.files.types.join(', ')}` : ''}
                              {state.config.files.public ? ' · public links allowed' : ''}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-devr-elements-textSecondary">
                            {describeRule(state.config.files.read, 'the uploader')}
                          </td>
                          <td className="px-4 py-2.5 text-devr-elements-textSecondary">
                            {describeRule(state.config.files.upload, 'the uploader')}
                          </td>
                          <td className="px-4 py-2.5 text-devr-elements-textTertiary">—</td>
                          <td className="px-4 py-2.5 text-devr-elements-textSecondary">
                            {describeRule(state.config.files.delete, 'the uploader')}
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : null}
          </>
        )}
      </main>
    </div>
  );
}
