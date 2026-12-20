import type { ReactNode } from 'react';
import { cacheReusePercent, formatUsd } from '~/lib/team/model-prices';
import type { Breakdown } from '~/lib/team/usage-analytics';
import type { UsageUnits } from '~/lib/team/usage-units';

/*
 * One breakdown (by service, model, project...): a row per entry with an inline bar for its
 * share of the spend (one series, so one color), the amount, tokens and requests.
 */

export function tokenCount(count: number): string {
  if (count >= 1_000_000) {
    return `${(count / 1_000_000).toFixed(1)}M`;
  }

  if (count >= 1_000) {
    return `${Math.round(count / 1_000)}k`;
  }

  return String(count);
}

export function BreakdownList({
  entries,
  empty,
  limit = 8,
  extra,
  units,
}: {
  entries: Breakdown[];
  empty: string;
  limit?: number;
  extra?: (entry: Breakdown) => ReactNode;

  /** The amounts are in the edition's units (Devr Cloud): shown on their own, without tokens. */
  units?: UsageUnits | null;
}) {
  if (entries.length === 0) {
    return <p className="px-5 py-4 text-[13.5px] text-devr-elements-textSecondary">{empty}</p>;
  }

  const amount = units ? units.text : formatUsd;
  const shown = entries.slice(0, limit);
  const rest = entries.slice(limit);
  const max = Math.max(...shown.map((entry) => entry.usd), 0.000001);
  const total = entries.reduce((sum, entry) => sum + entry.usd, 0);

  return (
    <ul>
      {shown.map((entry) => {
        const share = total > 0 ? Math.round((entry.usd / total) * 100) : 0;
        const reuse = cacheReusePercent(entry.input, entry.cacheRead);

        return (
          <li
            key={entry.key || 'none'}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 border-b border-devr-elements-borderColor px-5 py-3 last:border-b-0"
          >
            <div className="min-w-0">
              <div className="truncate text-[14px] font-medium text-devr-elements-textPrimary" title={entry.label}>
                {entry.label}
                {entry.detail ? (
                  <span className="ml-1.5 text-[12.5px] font-normal text-devr-elements-textTertiary">
                    {entry.detail}
                  </span>
                ) : null}
              </div>
              <div className="text-[12.5px] text-devr-elements-textSecondary">
                {units
                  ? ''
                  : `${tokenCount(entry.input)} in · ${tokenCount(entry.output)} out${reuse > 0 ? ` · ${reuse}% from cache` : ''} · `}
                {entry.requests.toLocaleString('en-US')} {units && entry.requests === 1 ? 'request' : 'requests'}
                {!units && entry.ownUsd > 0 && entry.teamUsd > 0 ? ` · ${formatUsd(entry.ownUsd)} on own keys` : ''}
              </div>
            </div>
            <div className="flex items-center gap-3">
              {extra ? extra(entry) : null}
              <div className="text-right">
                <div className="text-[14px] font-medium tabular-nums text-devr-elements-textPrimary">
                  {amount(entry.usd)}
                </div>
                <div className="text-[12px] tabular-nums text-devr-elements-textTertiary">{share}%</div>
              </div>
            </div>
            <div className="col-span-2 h-1.5 overflow-hidden rounded-full bg-devr-elements-background-depth-3">
              <div
                className="h-full rounded-full bg-[var(--viz-series-1)]"
                style={{ width: `${Math.max(entry.usd > 0 ? 1.5 : 0, (entry.usd / max) * 100)}%` }}
              />
            </div>
          </li>
        );
      })}
      {rest.length > 0 ? (
        <li className="px-5 py-3 text-[13px] text-devr-elements-textSecondary">
          {rest.length} more, {amount(rest.reduce((sum, entry) => sum + entry.usd, 0))} together. Export the CSV to see
          them all.
        </li>
      ) : null}
    </ul>
  );
}
