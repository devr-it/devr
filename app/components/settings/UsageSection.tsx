import { usageUnits } from '@devr/cloud/usage-units';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { FieldError, Group, inputClass, primaryButton, quietButton, Row, SectionHeader, SkeletonRows } from './ui';
import { useCloudEdition } from '~/components/team/StudioRail';
import { BreakdownList, tokenCount } from '~/components/usage/Breakdown';
import { SpendChart } from '~/components/usage/SpendChart';
import type { PersonRow, UsageAnalytics } from '~/lib/.server/team/usage-analytics';
import { TYPICAL_APP_COST, type AiBudgets } from '~/lib/team/ai-usage';
import { formatUsd } from '~/lib/team/model-prices';
import { isAdminRole, roleLabel } from '~/lib/team/roles';
import { percentChange, type RangePreset, type UsageSource } from '~/lib/team/usage-analytics';
import type { SettingsAccount } from '~/routes/settings';
import { classNames as cx } from '~/utils/classNames';
import { userMessage } from '~/utils/userMessage';

type UsageReply = { ok?: boolean; error?: string; budgets?: AiBudgets };

/* Sends one change to /api/usage. Returns the reply, or an error text when it did not take. */
async function postUsage(change: Record<string, unknown>): Promise<{ reply: UsageReply; failed?: string }> {
  const response = await fetch('/api/usage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(change),
  });

  const reply = (await response.json()) as UsageReply;

  return response.ok && reply.ok ? { reply } : { reply, failed: reply.error || '' };
}

/*
 * Settings → Usage: what the AI cost over a date range, by day, person, service, model, project
 * and kind of work, on the organization's key and on people's own keys; plus spending limits
 * for the organization and for each person. Admins and the owner see everyone; others see only
 * their own use. On Devr Cloud everything is in the edition's own units: the server sends the
 * amounts already converted, and there is no own-key split, token count or dollar.
 */

interface Filters {
  range: RangePreset;
  from: string;
  to: string;
  source: UsageSource;
  person: string;
  provider: string;
  model: string;
}

const INITIAL: Filters = { range: '30d', from: '', to: '', source: 'all', person: '', provider: '', model: '' };

const RANGES: Array<{ value: RangePreset; label: string }> = [
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'month', label: 'This month' },
  { value: '90d', label: 'Last 90 days' },
  { value: 'custom', label: 'Custom dates' },
];

const SOURCES: Array<{ value: UsageSource; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'team', label: 'Organization’s key' },
  { value: 'own', label: 'Own keys' },
];

function queryString(filters: Filters, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  params.set('range', filters.range);

  if (filters.range === 'custom') {
    if (filters.from) {
      params.set('from', filters.from);
    }

    if (filters.to) {
      params.set('to', filters.to);
    }
  }

  for (const key of ['source', 'person', 'provider', 'model'] as const) {
    if (filters[key] && filters[key] !== 'all') {
      params.set(key, filters[key]);
    }
  }

  for (const [key, value] of Object.entries(extra)) {
    params.set(key, value);
  }

  return params.toString();
}

const selectClass = cx(inputClass, 'h-9 w-auto min-w-0 max-w-[220px] py-0 pr-8 text-[13.5px]');

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-[14px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-4 py-3.5 shadow-[var(--studio-shadow-sm)]">
      <div className="text-[12.5px] text-devr-elements-textSecondary">{label}</div>
      <div className="mt-1 text-[22px] font-semibold tabular-nums tracking-[-0.02em] text-devr-elements-textPrimary">
        {value}
      </div>
      {note ? <div className="mt-0.5 text-[12px] text-devr-elements-textTertiary">{note}</div> : null}
    </div>
  );
}

function rangeLabel(from: string, to: string): string {
  const format = (day: string) =>
    new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });

  return from === to ? format(from) : `${format(from)} – ${format(to)}`;
}

/** The edition's own units for AI use; null where people see dollars (Community). */
const useUsageUnits = () => (useCloudEdition() ? usageUnits : null);

/** A limit as typed: at most two decimals. */
const limitText = (value: number) => String(Math.round(value * 100) / 100);

type Draft = Record<keyof AiBudgets, string>;

function toDraft(budgets: AiBudgets): Draft {
  const text = (value: number | null) => (value === null ? '' : limitText(value));

  return {
    perBuildUsd: text(budgets.perBuildUsd),
    perPersonDailyUsd: text(budgets.perPersonDailyUsd),
    perPersonMonthlyUsd: text(budgets.perPersonMonthlyUsd),
    workspaceMonthlyUsd: text(budgets.workspaceMonthlyUsd),
  };
}

function LimitInput({
  id,
  value,
  onChange,
  placeholder,
  label,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  label?: string;
  placeholder: string;
}) {
  const units = useUsageUnits();

  return (
    <div className={cx('relative', units ? 'w-40' : 'w-32')}>
      <span
        aria-hidden="true"
        className={cx(
          'pointer-events-none absolute top-1/2 -translate-y-1/2 text-[14px] text-devr-elements-textTertiary',
          units ? 'right-3' : 'left-3',
        )}
      >
        {units ? units.words.unit : '$'}
      </span>
      <input
        id={id}
        aria-label={label}
        inputMode="decimal"
        autoComplete="off"
        className={cx(inputClass, units ? 'pr-16' : 'pl-6')}
        {...{ value, placeholder }}
        onChange={({ target }) => onChange(target.value)}
      />
    </div>
  );
}

/** Spent against a limit: a thin meter, labeled, red only when the limit is reached. */
function Meter({ spent, limit, label }: { spent: number; limit: number | null; label: string }) {
  const amount = useUsageUnits()?.text ?? formatUsd;
  const reached = limit !== null && spent >= limit;
  const share = limit ? Math.min(100, (spent / limit) * 100) : 0;

  return (
    <div className="min-w-[120px]">
      <div className="flex justify-between gap-2 text-[12px] tabular-nums text-devr-elements-textSecondary">
        <span className="block">{label}</span>
        <span className={reached ? 'font-medium text-red-600 dark:text-red-400' : undefined}>
          {amount(spent)}
          {limit !== null ? ` / ${amount(limit)}` : ''}
          {reached ? ' · reached' : ''}
        </span>
      </div>
      {limit !== null ? (
        <div className="mt-1 h-1 overflow-hidden rounded-full bg-devr-elements-background-depth-3">
          <div
            className={cx('h-full rounded-full', reached ? 'bg-red-500' : 'bg-[var(--viz-series-1)]')}
            style={{ width: `${share}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}

function PersonLimitRow({ person, onSaved }: { person: PersonRow; onSaved: () => void }) {
  const cloud = useCloudEdition();
  const [formOpen, setFormOpen] = useState(false);
  const [daily, setDaily] = useState(person.ownDailyUsd === null ? '' : limitText(person.ownDailyUsd));
  const [monthly, setMonthly] = useState(person.ownMonthlyUsd === null ? '' : limitText(person.ownMonthlyUsd));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();

  const save = async (submitted: FormEvent) => {
    submitted.preventDefault();
    setBusy(true);
    setProblem(undefined);

    const retry = 'Could not save. Try again.';

    try {
      const limits = { dailyUsd: daily, monthlyUsd: monthly };
      const { failed } = await postUsage({ op: 'person-limits', userId: person.id, limits });

      if (failed !== undefined) {
        setProblem(failed || retry);
        return;
      }

      setFormOpen(false);
      onSaved();
    } catch {
      setProblem(retry);
    } finally {
      setBusy(false);
    }
  };

  const custom = person.ownDailyUsd !== null || person.ownMonthlyUsd !== null;

  return (
    <li className="border-b border-devr-elements-borderColor px-5 py-3.5 last:border-b-0">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="flex-1 min-w-0">
          <div className="truncate text-[14px] font-medium text-devr-elements-textPrimary">
            {person.name}
            {person.disabled ? (
              <span className="ml-1.5 text-[12px] font-normal text-devr-elements-textTertiary">no access</span>
            ) : null}
          </div>
          <div className="truncate text-[12.5px] text-devr-elements-textSecondary">
            {roleLabel(person.role)} · {custom ? 'Own limits' : 'Organization’s limits'}
          </div>
        </div>
        <div className="flex flex-wrap gap-4 items-center">
          <Meter label="Today" spent={person.todayUsd} limit={person.dailyUsd} />
          <Meter label="This month" spent={person.monthUsd} limit={person.monthlyUsd} />
          {formOpen ? null : (
            <button type="button" className={cx(quietButton, 'h-8 px-2.5')} onClick={() => setFormOpen(true)}>
              Set limit
            </button>
          )}
        </div>
      </div>
      {formOpen ? (
        <form onSubmit={save} noValidate className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-[12.5px] text-devr-elements-textSecondary">
            Per day
            <LimitInput
              id={`daily-${person.id}`}
              value={daily}
              onChange={setDaily}
              placeholder="Default"
              label={`${person.name}, per day`}
            />
          </label>
          <label className="text-[12.5px] text-devr-elements-textSecondary">
            Per month
            <LimitInput
              id={`monthly-${person.id}`}
              value={monthly}
              onChange={setMonthly}
              placeholder="Default"
              label={`${person.name}, per month`}
            />
          </label>
          <button type="submit" className={primaryButton} disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
          <button
            type="button"
            className={cx(quietButton, 'h-9 px-3')}
            onClick={() => {
              setFormOpen(false);
              setProblem(undefined);
            }}
          >
            Cancel
          </button>
          <p className="w-full text-[12px] text-devr-elements-textTertiary">
            Leave a box empty to use the organization’s limit.
            {cloud ? '' : ' Spend on a person’s own key never counts.'}
          </p>
          <FieldError id={`limit-error-${person.id}`} message={problem} />
        </form>
      ) : null}
    </li>
  );
}

function OrganizationLimits({ view, onSaved }: { view: UsageAnalytics; onSaved: () => void }) {
  const cloud = useCloudEdition();
  const units = useUsageUnits();
  const [draft, setDraft] = useState<Draft>(() => toDraft(view.budgets!));
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>();
  const [saved, setSaved] = useState(false);

  const update = (key: keyof AiBudgets) => (value: string) => {
    setDraft({ ...draft, [key]: value });
    setSaved(false);
    setSaveError(undefined);
  };

  const save = async (submitted: FormEvent) => {
    submitted.preventDefault();
    setIsSaving(true);
    setSaveError(undefined);

    try {
      const { reply, failed } = await postUsage({ op: 'budgets', budgets: draft });

      if (failed !== undefined || !reply.budgets) {
        setSaveError(failed || 'Could not save the limits. Try again.');
        return;
      }

      setDraft(toDraft(reply.budgets));
      setSaved(true);
      onSaved();
    } catch {
      setSaveError('Could not save the limits. Try again.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form onSubmit={save} noValidate>
      <Group
        title="Spending limits"
        description={
          units
            ? units.words.limitsHint
            : 'For spend on the organization’s key. Leave a box empty for no limit. Days and months are in UTC.'
        }
        action={
          <button type="submit" className={primaryButton} disabled={isSaving}>
            {isSaving ? 'Saving…' : saved ? 'Saved' : 'Save limits'}
          </button>
        }
      >
        <Row
          label="Pause each build at"
          htmlFor="limit-build"
          description="When one build passes this, the AI stops and asks whether to keep going. One click continues."
        >
          <LimitInput
            id="limit-build"
            value={draft.perBuildUsd}
            onChange={update('perBuildUsd')}
            placeholder={cloud ? 'No limit' : '3'}
          />
        </Row>
        <Row
          label="Each person, per day"
          htmlFor="limit-daily"
          description="After this, a person can’t start new AI work until tomorrow. You can set a different limit for anyone above."
        >
          <LimitInput
            id="limit-daily"
            value={draft.perPersonDailyUsd}
            onChange={update('perPersonDailyUsd')}
            placeholder="No limit"
          />
        </Row>
        <Row
          label="Each person, per month"
          htmlFor="limit-person-monthly"
          description="After this, a person can’t start new AI work until next month."
        >
          <LimitInput
            id="limit-person-monthly"
            value={draft.perPersonMonthlyUsd}
            onChange={update('perPersonMonthlyUsd')}
            placeholder="No limit"
          />
        </Row>
        <Row
          label="Whole organization, per month"
          htmlFor="limit-monthly"
          description={
            <>
              After this, nobody can start new AI work until next month.
              {cloud
                ? null
                : ` For ${view.members} ${view.members === 1 ? 'person' : 'people'} we suggest ${formatUsd(view.recommendedMonthlyUsd)}.`}
              {!cloud && draft.workspaceMonthlyUsd === '' ? (
                <button
                  type="button"
                  className={`${quietButton} ml-1 h-6 px-2`}
                  onClick={() => update('workspaceMonthlyUsd')(String(view.recommendedMonthlyUsd))}
                >
                  Use {formatUsd(view.recommendedMonthlyUsd)}
                </button>
              ) : null}
            </>
          }
        >
          <LimitInput
            id="limit-monthly"
            value={draft.workspaceMonthlyUsd}
            onChange={update('workspaceMonthlyUsd')}
            placeholder="No limit"
          />
        </Row>
      </Group>
      <FieldError id="limits-error" message={saveError} />
    </form>
  );
}

export default function UsageSection({ account }: { account: SettingsAccount | null }) {
  const admin = isAdminRole(account?.role);
  const cloud = useCloudEdition();
  const units = useUsageUnits();
  const [filters, setFilters] = useState<Filters>(INITIAL);
  const [view, setView] = useState<UsageAnalytics | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  const refresh = useCallback(() => setReload((count) => count + 1), []);

  useEffect(() => {
    if (!account) {
      return undefined;
    }

    if (filters.range === 'custom' && (!filters.from || !filters.to)) {
      return undefined;
    }

    // A newer filter change makes this answer stale; it is then dropped.
    let superseded = false;
    setIsLoading(true);

    const fetchView = async () => {
      const reply = await fetch(`/api/usage?${queryString(filters)}`);
      const payload = (await reply.json()) as UsageAnalytics & { error?: string };

      if (!reply.ok) {
        throw new Error(payload.error || 'Could not load usage.');
      }

      return payload;
    };

    fetchView().then(
      (fresh) => {
        if (!superseded) {
          setView(fresh);
          setLoadError(null);
          setIsLoading(false);
        }
      },
      (failure: unknown) => {
        if (!superseded) {
          setLoadError(userMessage(failure, 'Could not load usage.'));
          setIsLoading(false);
        }
      },
    );

    return () => {
      superseded = true;
    };
  }, [account, filters, reload]);

  const header = (
    <SectionHeader
      title={admin ? 'Usage' : 'My usage'}
      description={
        admin
          ? units
            ? units.words.aboutEveryone
            : 'What the AI cost, for whom and on what, and the limits that keep spending in check. Only token counts and amounts are kept, never what people wrote.'
          : units
            ? units.words.aboutOwn
            : 'What your AI use has cost. Only token counts and amounts are kept, never what you wrote.'
      }
    />
  );

  if (!account) {
    return <p className="py-6 text-[14px] text-devr-elements-textSecondary">Sign in to see AI usage.</p>;
  }

  const set = (change: Partial<Filters>) => setFilters((current) => ({ ...current, ...change }));

  const filterBar = (
    <div className="mb-5 flex flex-wrap items-center gap-2" role="group" aria-label="Filters">
      <select
        aria-label="Date range"
        className={selectClass}
        value={filters.range}
        onChange={({ target }) => {
          const range = target.value as RangePreset;
          set(
            range === 'custom' && view
              ? { range, from: filters.from || view.query.from, to: filters.to || view.query.to }
              : { range },
          );
        }}
      >
        {RANGES.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {filters.range === 'custom' ? (
        <>
          <input
            type="date"
            aria-label="From"
            className={cx(inputClass, 'h-9 w-auto py-0 text-[13.5px]')}
            value={filters.from}
            max={filters.to || undefined}
            onChange={(event) => set({ from: event.target.value })}
          />
          <input
            type="date"
            aria-label="To"
            className={cx(inputClass, 'h-9 w-auto py-0 text-[13.5px]')}
            value={filters.to}
            min={filters.from || undefined}
            onChange={(event) => set({ to: event.target.value })}
          />
        </>
      ) : null}
      {cloud ? null : (
        <div
          role="radiogroup"
          aria-label="Paid with"
          className="inline-flex h-9 items-center rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-0.5"
        >
          {SOURCES.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={filters.source === option.value}
              onClick={() => set({ source: option.value })}
              className={cx(
                'h-full rounded-[8px] px-2.5 text-[13px]',
                filters.source === option.value
                  ? 'bg-devr-elements-background-depth-3 font-medium text-devr-elements-textPrimary'
                  : 'text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
      {admin && view && view.options.people.length > 0 ? (
        <select
          aria-label="Person"
          className={selectClass}
          value={filters.person}
          onChange={(event) => set({ person: event.target.value })}
        >
          <option value="">Everyone</option>
          {view.options.people.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </select>
      ) : null}
      {!cloud && view && view.options.providers.length > 1 ? (
        <select
          aria-label="Service"
          className={selectClass}
          value={filters.provider}
          onChange={(event) => set({ provider: event.target.value, model: '' })}
        >
          <option value="">All services</option>
          {view.options.providers.map((provider) => (
            <option key={provider} value={provider}>
              {provider}
            </option>
          ))}
        </select>
      ) : null}
      {!cloud && view && view.options.models.length > 1 ? (
        <select
          aria-label="Model"
          className={selectClass}
          value={filters.model}
          onChange={(event) => set({ model: event.target.value })}
        >
          <option value="">All models</option>
          {view.options.models.map((model) => (
            <option key={model} value={model}>
              {model}
            </option>
          ))}
        </select>
      ) : null}
      <a
        href={`/api/usage?${queryString(filters, { format: 'csv' })}`}
        download
        className={cx(quietButton, 'ml-auto h-9 gap-1.5 px-3')}
      >
        <span aria-hidden="true" className="i-ph:download-simple" />
        Export CSV
      </a>
    </div>
  );

  if (loadError && !view) {
    return (
      <>
        {header}
        {filterBar}
        <p role="alert" className="text-[14px] text-red-600 dark:text-red-400">
          {loadError}
        </p>
      </>
    );
  }

  if (!view) {
    return (
      <>
        {header}
        {filterBar}
        <SkeletonRows rows={4} />
      </>
    );
  }

  const { summary } = view;
  const change = percentChange(summary.totals.usd, view.previousUsd);

  const versusBefore =
    change === null
      ? null
      : `${change > 0 ? '+' : ''}${change}% vs the ${view.query.preset === 'month' ? 'days before' : 'period before'}`;

  const showOwn = filters.source !== 'team';
  const nothing = summary.totals.requests === 0;

  return (
    <>
      {header}
      {filterBar}

      <div aria-busy={isLoading} className={cx('transition-opacity', isLoading && 'opacity-60')}>
        <p className="mb-3 px-1 text-[13px] text-devr-elements-textSecondary">
          {rangeLabel(view.query.from, view.query.to)}
          {loadError ? <span className="ml-2 text-red-600 dark:text-red-400">{loadError}</span> : null}
        </p>

        <div className={cx('mb-8 grid grid-cols-2 gap-3', units ? 'lg:grid-cols-3' : 'lg:grid-cols-4')}>
          {units ? (
            <>
              <Stat label={units.words.used} value={units.text(summary.totals.usd)} note={versusBefore ?? undefined} />
              <Stat label="Requests" value={summary.totals.requests.toLocaleString('en-US')} />
              {admin ? <Stat label="People who used AI" value={String(summary.activePeople)} /> : null}
            </>
          ) : (
            <>
              <Stat
                label="Spent on AI"
                value={formatUsd(summary.totals.usd)}
                note={versusBefore ?? `${summary.totals.requests.toLocaleString('en-US')} requests`}
              />
              <Stat
                label="On the organization’s key"
                value={formatUsd(summary.totals.teamUsd)}
                note={
                  summary.totals.ownUsd > 0 ? `${formatUsd(summary.totals.ownUsd)} on own keys` : 'No own-key spend'
                }
              />
              <Stat
                label="Tokens"
                value={tokenCount(summary.totals.input + summary.totals.output)}
                note={`${tokenCount(summary.totals.input)} in · ${tokenCount(summary.totals.output)} out`}
              />
              <Stat
                label="Saved by the cache"
                value={formatUsd(summary.totals.cacheSavedUsd)}
                note={
                  admin
                    ? `${summary.activePeople} ${summary.activePeople === 1 ? 'person' : 'people'} used AI`
                    : undefined
                }
              />
            </>
          )}
        </div>

        <Group title={units ? units.words.perDay : 'Spend per day'}>
          {nothing ? (
            <p className="px-5 py-6 text-[13.5px] text-devr-elements-textSecondary">
              No AI use in this period{filters.provider || filters.model || filters.person ? ' with these filters' : ''}
              .
            </p>
          ) : (
            <SpendChart daily={summary.daily} showOwn={showOwn} units={units} />
          )}
        </Group>

        {admin && view.people ? (
          <Group
            title="People and limits"
            description={`This month and today${cloud ? '' : ', on the organization’s key'}. Set a different limit for anyone.`}
          >
            <ul>
              {view.people
                .filter((person) => !person.disabled || person.monthUsd > 0)
                .map((person) => (
                  <PersonLimitRow
                    key={`${person.id}:${person.ownDailyUsd}:${person.ownMonthlyUsd}`}
                    person={person}
                    onSaved={refresh}
                  />
                ))}
            </ul>
          </Group>
        ) : null}

        {admin && !filters.person ? (
          <Group title="By person">
            <BreakdownList entries={summary.byPerson} empty="Nobody has used the AI in this period." units={units} />
          </Group>
        ) : null}

        {cloud ? (
          <Group title="By kind of work">
            <BreakdownList entries={summary.byTask} empty="No AI use in this period." limit={6} units={units} />
          </Group>
        ) : (
          <>
            <div className="grid gap-x-6 lg:grid-cols-2">
              <Group title="By service">
                <BreakdownList entries={summary.byProvider} empty="No AI use in this period." limit={6} />
              </Group>
              <Group title="By kind of work">
                <BreakdownList entries={summary.byTask} empty="No AI use in this period." limit={6} />
              </Group>
            </div>

            <Group title="By model">
              <BreakdownList entries={summary.byModel} empty="No AI use in this period." />
            </Group>
          </>
        )}

        <Group title="By project">
          <BreakdownList entries={summary.byProject} empty="No project used the AI in this period." units={units} />
        </Group>

        {!cloud && summary.totals.unpricedTokens > 0 ? (
          <p className="mb-8 px-1 text-[13px] text-devr-elements-textSecondary">
            {tokenCount(summary.totals.unpricedTokens)} tokens used a model without a known price. They’re counted in
            tokens but not in the amounts above.
          </p>
        ) : null}
      </div>

      {admin && view.budgets ? (
        <OrganizationLimits key={JSON.stringify(view.budgets)} view={view} onSaved={refresh} />
      ) : null}

      {cloud ? null : (
        <p className="mb-8 max-w-[60ch] text-[13px] leading-relaxed text-devr-elements-textSecondary">
          {TYPICAL_APP_COST}
        </p>
      )}
    </>
  );
}
