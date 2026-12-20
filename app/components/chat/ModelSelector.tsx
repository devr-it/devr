import * as Popover from '@radix-ui/react-popover';
import React, { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { contextSize, isFreeModel, rankBy } from './model-search';
import { useTeamDefaults } from '~/lib/hooks/useTeamDefaults';
import type { ModelInfo } from '~/lib/models/types';
import { LOCAL_PROVIDERS } from '~/lib/stores/integrations/providers';
import type { ProviderInfo } from '~/types/model';
import { classNames } from '~/utils/classNames';

/*
 * The full service and model picker ("More settings" on the prompt box, solo
 * mode): two searchable lists. Choosing a service also picks its first model.
 */

interface PickerProps<T> {
  label: string;
  value: ReactNode;
  items: T[];
  keyOf: (item: T) => string;
  selected?: string;
  search: (items: T[], query: string) => T[];
  render: (item: T) => ReactNode;
  onPick: (item: T) => void;
  empty: (query: string) => string;
  toolbar?: ReactNode;
}

function SearchPicker<T>({
  label,
  value,
  items,
  keyOf,
  selected,
  search,
  render,
  onPick,
  empty,
  toolbar,
}: PickerProps<T>) {
  const id = useId();
  const [open, setOpen] = useState<boolean>(false);
  const [query, setQuery] = useState<string>('');
  const [active, setActive] = useState(0);
  const shown = useMemo(() => search(items, query), [items, query, search]);

  useEffect(() => setActive(0), [query, open]);

  const choose = (item: T | undefined) => {
    if (item === undefined) {
      return;
    }

    onPick(item);
    setOpen(false);
    setQuery('');
  };

  // Arrows move the highlight within the results; Enter takes the highlighted one.
  const moveBy: Partial<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1 };

  const onSearchKey = (press: React.KeyboardEvent<HTMLInputElement>) => {
    const step = moveBy[press.key];

    if (step !== undefined) {
      press.preventDefault();
      setActive((index) => Math.min(Math.max(index + step, 0), shown.length - 1));

      return;
    }

    if (press.key === 'Enter') {
      press.preventDefault();
      choose(shown[active]);
    }
  };

  const caret = `i-ph:caret-down shrink-0 text-devr-elements-textSecondary${open ? ' rotate-180' : ''}`;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild={true}>
        <button
          type="button"
          aria-label={label}
          className="flex w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-3 py-2 text-left text-sm text-devr-elements-textPrimary outline-none focus-visible:ring-2 focus-visible:ring-accent-500/50"
        >
          <span className="flex min-w-0 items-center gap-2 truncate">{value}</span>
          <span className={caret} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          className="z-50 w-[var(--radix-popover-trigger-width)] min-w-64 rounded-lg border border-devr-elements-borderColor bg-devr-elements-background-depth-2 p-2 shadow-lg"
        >
          <input
            autoFocus
            type="search"
            value={query}
            placeholder="Search…"
            aria-label={`Search ${label.toLowerCase()}`}
            aria-controls={id}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onSearchKey}
            className="w-full rounded-md border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-2.5 py-1.5 text-sm text-devr-elements-textPrimary outline-none placeholder:text-devr-elements-textTertiary focus:ring-2 focus:ring-accent-500/40"
          />
          {toolbar ? <div className="mt-2">{toolbar}</div> : null}
          <ul id={id} role="listbox" aria-label={label} className="mt-2 max-h-60 overflow-y-auto">
            {shown.length ? (
              shown.map((item, index) => {
                const key = keyOf(item);
                const isSelected = key === selected;
                const lit = index === active || isSelected ? ' bg-devr-elements-background-depth-3' : '';

                return (
                  <li
                    key={key}
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => choose(item)}
                    className={`cursor-pointer rounded-md px-2.5 py-1.5 text-sm text-devr-elements-textPrimary${lit}`}
                  >
                    {render(item)}
                  </li>
                );
              })
            ) : (
              <li className="px-2.5 py-3 text-sm text-devr-elements-textTertiary">{empty(query)}</li>
            )}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function LocalDot({ running }: { running: boolean }) {
  return (
    <span
      className={classNames('h-2 w-2 shrink-0 rounded-full', running ? 'bg-green-500' : 'bg-red-400')}
      title={running ? 'Running' : 'Not reachable'}
    />
  );
}

type ModelSelectorProps = {
  /** The chosen model and service, and how to change them. */
  model?: string;
  provider?: ProviderInfo;
  setModel?(name: string): void;
  setProvider?(service: ProviderInfo): void;

  /** Everything on offer; models carry the name of the service they belong to. */
  providerList: ProviderInfo[];
  modelList: ModelInfo[];

  /** Accepted for the panel's sake; the picker itself does not read keys. */
  apiKeys: Record<string, string>;

  /** "all" or a service name while its models load. */
  modelLoading?: string;
};

const FILTER_ON = 'border-accent-500/40 bg-accent-500/15 text-accent-600 dark:text-accent-400';
const FILTER_OFF = 'border-devr-elements-borderColor text-devr-elements-textSecondary';

const searchProviders = (items: ProviderInfo[], query: string) =>
  rankBy(
    items,
    query,
    (item) => [item.name],
    (item) => item.name,
  );

const searchModels = (items: ModelInfo[], query: string) =>
  rankBy(
    items,
    query,
    (item) => [item.label, item.name, contextSize(item.maxTokenAllowed)],
    (item) => item.label,
  );

export function ModelSelector(props: ModelSelectorProps) {
  const { model, provider, setModel, setProvider, providerList, modelList, modelLoading } = props;
  const teamDefaults = useTeamDefaults();
  const [freeOnly, setFreeOnly] = useState(false);
  const running = (name: string) => modelList.some((candidate) => candidate.provider === name);

  const models = useMemo(
    () =>
      modelList.filter(
        (candidate) => candidate.provider === provider?.name && candidate.name && (!freeOnly || isFreeModel(candidate)),
      ),
    [modelList, provider?.name, freeOnly],
  );

  useEffect(() => setFreeOnly(false), [provider?.name]);

  const pickProvider = (next: ProviderInfo) => {
    setProvider?.(next);

    const first = modelList.find((candidate) => candidate.provider === next.name);

    if (first) {
      setModel?.(first.name);
    }
  };

  // The saved service is no longer offered: start on the team's default, else the first one.
  useEffect(() => {
    if (!providerList.length || !provider || providerList.some((item) => item.name === provider.name)) {
      return;
    }

    const teamProvider = providerList.find((item) => item.name === teamDefaults?.defaultProvider);

    if (teamProvider && teamDefaults?.defaultModel) {
      setProvider?.(teamProvider);
      setModel?.(teamDefaults.defaultModel);

      return;
    }

    pickProvider(teamProvider ?? providerList[0]);
  }, [providerList, provider, modelList, teamDefaults]);

  if (!providerList.length) {
    return (
      <p className="mb-2 rounded-lg border border-devr-elements-borderColor p-4 text-center text-sm text-devr-elements-textPrimary">
        No AI services are on. Turn one on in Settings → Models to start building.
      </p>
    );
  }

  const loading = modelLoading === 'all' || modelLoading === provider?.name;
  const isLocal = Boolean(provider && LOCAL_PROVIDERS.includes(provider.name));
  const current = modelList.find((candidate) => candidate.name === model);

  const emptyModels = (query: string) => {
    if (loading) {
      return 'Loading models…';
    }

    if (query) {
      return `No model matches "${query}"${freeOnly ? ' (free only)' : ''}`;
    }

    return isLocal ? `${provider?.name} lists no models. Check that it is running.` : 'No models available';
  };

  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      <div className="w-full sm:w-[30%]">
        <SearchPicker
          label="AI service"
          value={
            <>
              {isLocal && provider ? <LocalDot running={running(provider.name)} /> : null}
              {provider?.name ?? 'Choose a service'}
            </>
          }
          items={providerList}
          keyOf={(item) => item.name}
          selected={provider?.name}
          search={searchProviders}
          onPick={pickProvider}
          empty={(query) => (query ? `No service matches "${query}"` : 'No services')}
          render={(item) => (
            <span className="flex items-center gap-2">
              {LOCAL_PROVIDERS.includes(item.name) ? <LocalDot running={running(item.name)} /> : null}
              {item.name}
            </span>
          )}
        />
      </div>
      <div className="w-full sm:w-[70%]">
        <SearchPicker
          label="Model"
          value={current?.label ?? 'Choose a model'}
          items={models}
          keyOf={(item) => item.name}
          selected={model}
          search={searchModels}
          onPick={(item) => setModel?.(item.name)}
          empty={emptyModels}
          toolbar={
            provider?.name === 'OpenRouter' ? (
              <button
                type="button"
                aria-pressed={freeOnly}
                onClick={() => setFreeOnly(!freeOnly)}
                className={`rounded-md border px-2 py-1 text-xs font-medium ${freeOnly ? FILTER_ON : FILTER_OFF}`}
              >
                Free models only
              </button>
            ) : null
          }
          render={(item) => (
            <span className="flex items-center justify-between gap-3">
              <span className="truncate">{item.label}</span>
              <span className="shrink-0 text-xs text-devr-elements-textTertiary">
                {isFreeModel(item) ? 'Free · ' : ''}
                {contextSize(item.maxTokenAllowed)} tokens
              </span>
            </span>
          )}
        />
      </div>
    </div>
  );
}
