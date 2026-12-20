import { useEffect, useMemo, useRef, useState } from 'react';
import { formatUsd } from '~/lib/team/model-prices';
import type { DayPoint } from '~/lib/team/usage-analytics';
import type { UsageUnits } from '~/lib/team/usage-units';
import { classNames } from '~/utils/classNames';

/*
 * Daily spend as stacked bars: the organization's key (series 1) under people's own keys
 * (series 2). Thin bars with a 2px gap between segments, rounded only at the top, a recessive
 * grid, a hover tooltip per day, a legend when both series appear, and a table view.
 * With `units` (Devr Cloud) the amounts are in the edition's units and there is one series.
 */

const HEIGHT = 200;
const PAD = { top: 12, right: 8, bottom: 26, left: 48 };

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(640);

  useEffect(() => {
    const element = ref.current;

    if (!element) {
      return undefined;
    }

    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(280, Math.floor(entry.contentRect.width))));
    observer.observe(element);

    return () => observer.disconnect();
  }, []);

  return [ref, width] as const;
}

/** A round number at or above `max` with 4 even steps. */
function niceMax(max: number): number {
  if (max <= 0) {
    return 1;
  }

  const raw = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((candidate) => candidate >= raw) ?? raw;

  return step * 4;
}

function axisUsd(value: number): string {
  if (value === 0) {
    return '$0';
  }

  return value >= 1000
    ? `$${(value / 1000).toFixed(value % 1000 === 0 ? 0 : 1)}k`
    : value < 1
      ? `$${value.toFixed(2)}`
      : `$${value % 1 === 0 ? value : value.toFixed(1)}`;
}

/** The edition's units on the axis: "0", "250", "1.5k". */
function axisUnits(value: number): string {
  return value >= 1000
    ? `${(value / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })}k`
    : value.toLocaleString('en-US', { maximumFractionDigits: 0 });
}

function dayLabel(day: string, long = false): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(long ? { weekday: 'short' } : {}),
    timeZone: 'UTC',
  });
}

/** A bar segment with a rounded top (4px) and a square base. */
function segmentPath(x: number, y: number, width: number, height: number, roundTop: boolean): string {
  if (height <= 0) {
    return '';
  }

  const r = roundTop ? Math.min(4, width / 2, height) : 0;

  return `M${x},${y + height}V${y + r}${r ? `Q${x},${y} ${x + r},${y}` : ''}H${x + width - r}${r ? `Q${x + width},${y} ${x + width},${y + r}` : ''}V${y + height}Z`;
}

export function SpendChart({
  daily,
  showOwn,
  units,
}: {
  daily: DayPoint[];
  showOwn: boolean;
  units?: UsageUnits | null;
}) {
  const amount = units ? units.text : formatUsd;
  const axis = units ? axisUnits : axisUsd;

  const [containerRef, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);

  const hasOwn = !units && showOwn && daily.some((point) => point.ownUsd > 0);
  const hasTeam = daily.some((point) => point.teamUsd > 0);

  // In units, four whole-number steps at least.
  const max = niceMax(Math.max(units ? 4 : 0, ...daily.map((point) => point.teamUsd + point.ownUsd)));

  const plotWidth = width - PAD.left - PAD.right;
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const slot = plotWidth / Math.max(1, daily.length);
  const barWidth = Math.max(2, Math.min(28, slot * 0.62));
  const y = (value: number) => PAD.top + plotHeight - (value / max) * plotHeight;
  const ticks = [0, 1, 2, 3, 4].map((step) => (max / 4) * step);

  // About six date labels, always including the first and last day.
  const labelEvery = Math.max(1, Math.ceil(daily.length / Math.max(2, Math.floor(plotWidth / 72))));

  const total = useMemo(() => daily.reduce((sum, point) => sum + point.teamUsd + point.ownUsd, 0), [daily]);
  const hovered = hover === null ? null : daily[hover];

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 px-5 pt-4 text-[12.5px] text-devr-elements-textSecondary">
        {hasOwn ? (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="h-2.5 w-2.5 rounded-[3px] bg-[var(--viz-series-1)]" />
              Organization’s key
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="h-2.5 w-2.5 rounded-[3px] bg-[var(--viz-series-2)]" />
              People’s own keys
            </span>
          </>
        ) : (
          <span>
            {units ? units.words.usedPerDay : hasTeam ? 'Spend per day' : 'Spend per day, on people’s own keys'}
          </span>
        )}
        <button
          type="button"
          onClick={() => setAsTable(!asTable)}
          className="ml-auto rounded-md px-1.5 py-0.5 text-[12.5px] text-devr-elements-textSecondary underline-offset-2 hover:text-devr-elements-textPrimary hover:underline"
        >
          {asTable ? 'Show chart' : 'Show as table'}
        </button>
      </div>

      {asTable ? (
        <div className="max-h-[260px] overflow-y-auto px-5 pb-4">
          <table className="w-full text-[13px] tabular-nums">
            <thead className="text-left text-devr-elements-textTertiary">
              <tr>
                <th className="py-1.5 font-medium">Day</th>
                <th className="py-1.5 text-right font-medium">{units ? units.words.column : 'Organization’s key'}</th>
                {hasOwn ? <th className="py-1.5 text-right font-medium">Own keys</th> : null}
                <th className="py-1.5 text-right font-medium">Requests</th>
              </tr>
            </thead>
            <tbody className="text-devr-elements-textPrimary">
              {[...daily].reverse().map((point) => (
                <tr key={point.day} className="border-t border-devr-elements-borderColor">
                  <td className="py-1.5">{dayLabel(point.day, true)}</td>
                  <td className="py-1.5 text-right">{amount(point.teamUsd)}</td>
                  {hasOwn ? <td className="py-1.5 text-right">{amount(point.ownUsd)}</td> : null}
                  <td className="py-1.5 text-right">{point.requests.toLocaleString('en-US')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div ref={containerRef} className="relative px-2 pb-2">
          <svg
            width={width}
            height={HEIGHT}
            role="img"
            aria-label={`${units ? units.words.used : 'AI spend'} per day, ${amount(total)} in total`}
            className="block max-w-full"
            onMouseLeave={() => setHover(null)}
          >
            {ticks.map((tick) => (
              <g key={tick}>
                <line
                  x1={PAD.left}
                  x2={width - PAD.right}
                  y1={y(tick)}
                  y2={y(tick)}
                  className={tick === 0 ? 'stroke-devr-elements-borderColorActive' : 'stroke-devr-elements-borderColor'}
                  strokeWidth={1}
                  strokeOpacity={tick === 0 ? 0.35 : 1}
                />
                <text
                  x={PAD.left - 8}
                  y={y(tick)}
                  dy="0.32em"
                  textAnchor="end"
                  className="fill-devr-elements-textTertiary text-[11px] tabular-nums"
                >
                  {axis(tick)}
                </text>
              </g>
            ))}

            {daily.map((point, index) => {
              const x = PAD.left + index * slot + (slot - barWidth) / 2;
              const teamHeight = y(0) - y(point.teamUsd);
              const ownHeight = hasOwn ? y(0) - y(point.ownUsd) : 0;
              const gap = teamHeight > 0 && ownHeight > 0 ? 2 : 0;
              const dimmed = hover !== null && hover !== index;

              return (
                <g key={point.day} opacity={dimmed ? 0.45 : 1}>
                  <path
                    d={segmentPath(x, y(0) - teamHeight, barWidth, teamHeight, ownHeight === 0)}
                    fill="var(--viz-series-1)"
                  />
                  {ownHeight > 0 ? (
                    <path
                      d={segmentPath(x, y(0) - teamHeight - gap - ownHeight, barWidth, ownHeight, true)}
                      fill="var(--viz-series-2)"
                    />
                  ) : null}
                  {(index % labelEvery === 0 && daily.length - 1 - index >= labelEvery * 0.75) ||
                  index === daily.length - 1 ? (
                    <text
                      x={x + barWidth / 2}
                      y={HEIGHT - 8}
                      textAnchor={index === 0 ? 'start' : index === daily.length - 1 ? 'end' : 'middle'}
                      className="fill-devr-elements-textTertiary text-[11px]"
                    >
                      {dayLabel(point.day)}
                    </text>
                  ) : null}
                  {/* Hit target: the whole column, bigger than the bar. */}
                  <rect
                    x={PAD.left + index * slot}
                    y={PAD.top}
                    width={slot}
                    height={plotHeight}
                    fill="transparent"
                    onMouseEnter={() => setHover(index)}
                    onFocus={() => setHover(index)}
                    onBlur={() => setHover(null)}
                    tabIndex={-1}
                  />
                </g>
              );
            })}
          </svg>

          {hovered && hover !== null ? (
            <div
              role="status"
              className={classNames(
                'pointer-events-none absolute top-1 z-10 min-w-[160px] rounded-xl border border-devr-elements-borderColor',
                'bg-devr-elements-background-depth-1 px-3 py-2 text-[12.5px] shadow-[var(--studio-shadow-md)]',
              )}
              style={{
                left: Math.min(Math.max(8, PAD.left + hover * slot + slot / 2 - 80), Math.max(8, width - 176)),
              }}
            >
              <div className="mb-1 font-medium text-devr-elements-textPrimary">{dayLabel(hovered.day, true)}</div>
              <div className="flex items-center justify-between gap-4 text-devr-elements-textSecondary">
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden="true" className="h-2 w-2 rounded-[2px] bg-[var(--viz-series-1)]" />
                  {units ? 'Used' : 'Organization'}
                </span>
                <span className="tabular-nums text-devr-elements-textPrimary">{amount(hovered.teamUsd)}</span>
              </div>
              {hasOwn ? (
                <div className="flex items-center justify-between gap-4 text-devr-elements-textSecondary">
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className="h-2 w-2 rounded-[2px] bg-[var(--viz-series-2)]" />
                    Own keys
                  </span>
                  <span className="tabular-nums text-devr-elements-textPrimary">{amount(hovered.ownUsd)}</span>
                </div>
              ) : null}
              <div className="mt-1 text-devr-elements-textTertiary">
                {hovered.requests.toLocaleString('en-US')} requests
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
