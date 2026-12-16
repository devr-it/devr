import { useEffect, useState } from 'react';
import { Group, SectionHeader, SkeletonRows } from './ui';
import { formatDuration, TIMING_METRICS, type TimingMetric, type TimingSummary } from '~/lib/team/build-timing';
import { isAdminRole } from '~/lib/team/roles';
import type { SettingsAccount } from '~/routes/settings';
import { userMessage } from '~/utils/userMessage';

/* Settings → Build speed (admins): how long builds take, from the timings each browser reports. */

type Report = Record<'all' | 'firstBuild', Record<TimingMetric, TimingSummary>>;

type State =
  { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; days: number; report: Report };

function SpeedTable({ title, description, rows }: { title: string; description: string; rows: Report['all'] }) {
  return (
    <Group title={title} description={description}>
      <table className="w-full text-left text-[14px]">
        <thead>
          <tr className="border-b border-devr-elements-borderColor text-[12.5px] text-devr-elements-textSecondary">
            <th scope="col" className="px-5 py-2.5 font-medium">
              Timing
            </th>
            <th scope="col" className="px-3 py-2.5 text-right font-medium">
              Builds
            </th>
            <th scope="col" className="px-3 py-2.5 text-right font-medium">
              Typical (median)
            </th>
            <th scope="col" className="px-5 py-2.5 text-right font-medium">
              Slow (p90)
            </th>
          </tr>
        </thead>
        <tbody>
          {TIMING_METRICS.map(({ key, label }) => (
            <tr key={key} className="border-b border-devr-elements-borderColor last:border-b-0">
              <th scope="row" className="px-5 py-3 font-medium text-devr-elements-textPrimary">
                {label}
              </th>
              <td className="px-3 py-3 text-right tabular-nums text-devr-elements-textSecondary">{rows[key].count}</td>
              <td className="px-3 py-3 text-right tabular-nums text-devr-elements-textPrimary">
                {formatDuration(rows[key].median)}
              </td>
              <td className="px-5 py-3 text-right tabular-nums text-devr-elements-textPrimary">
                {formatDuration(rows[key].p90)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Group>
  );
}

export default function BuildSpeedSection({ account }: { account: SettingsAccount | null }) {
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    if (!isAdminRole(account?.role)) {
      return undefined;
    }

    let cancelled = false;

    fetch('/api/telemetry')
      .then(async (response) => {
        const data = (await response.json()) as { days?: number; report?: Report; error?: string };

        if (!response.ok || !data.report) {
          throw new Error(data.error || 'Could not load build speed.');
        }

        if (!cancelled) {
          setState({ status: 'ready', days: data.days ?? 30, report: data.report });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({ status: 'error', message: userMessage(error, 'Could not load build speed.') });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [account?.role]);

  if (!isAdminRole(account?.role)) {
    return <p className="py-6 text-[14px] text-devr-elements-textSecondary">Only admins can see build speed.</p>;
  }

  return (
    <>
      <SectionHeader
        title="Build speed"
        description="How long people wait, measured from sending a request. Only times are recorded: no names, projects or messages."
      />
      {state.status === 'loading' ? (
        <SkeletonRows rows={3} />
      ) : state.status === 'error' ? (
        <p role="alert" className="py-6 text-[14px] text-devr-elements-textSecondary">
          {state.message}
        </p>
      ) : (
        <>
          <SpeedTable
            title="New apps"
            description={`First builds from a one-line request, last ${state.days} days.`}
            rows={state.report.firstBuild}
          />
          <SpeedTable
            title="Every build"
            description={`New apps and changes to existing ones, last ${state.days} days.`}
            rows={state.report.all}
          />
        </>
      )}
    </>
  );
}
