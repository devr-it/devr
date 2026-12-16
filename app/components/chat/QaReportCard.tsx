import { useStore } from '@nanostores/react';
import { memo, useState } from 'react';
import { qaView, type QaView } from '~/lib/stores/qa';
import { qaCounts, qaHeadline, qaNotCovered } from '~/lib/team/qa-report';
import type { QaCheckResult } from '~/lib/team/qa-runner';
import { classNames } from '~/utils/classNames';

/*
 * The automatic app check, as a calm card above the chat input: what is being
 * checked, then "Checked 9 things · 7 passed · 2 need fixing", with each check
 * and its evidence one click away.
 */

const STATUS_ICON: Record<QaCheckResult['status'], string> = {
  passed: 'i-ph:check-circle text-devr-elements-icon-success',
  failed: 'i-ph:x-circle text-devr-elements-icon-error',
  skipped: 'i-ph:minus-circle text-devr-elements-textTertiary',
};

function lead(view: QaView): { icon: string; title: string; detail?: string } | null {
  switch (view.status) {
    case 'idle':
      return null;
    case 'planning':
      return { icon: 'i-svg-spinners:90-ring-with-bg', title: 'Devr is planning how to test the app…' };
    case 'running':
      return {
        icon: 'i-svg-spinners:90-ring-with-bg',
        title: view.recheck ? 'Checking the fixes…' : 'Devr is testing the app…',
        detail:
          view.total > 0
            ? `${Math.min(view.done + 1, view.total)} of ${view.total}${view.title ? `: ${view.title}` : ''}`
            : undefined,
      };
    case 'fixing':
      return {
        icon: 'i-ph:wrench text-devr-elements-textSecondary',
        title: qaHeadline(view.report),
        detail:
          qaCounts(view.report).missing.length > 0
            ? `Building what's missing from the brief (round ${view.round} of ${view.max})…`
            : `Fixing automatically (round ${view.round} of ${view.max})…`,
      };
    case 'done':
      return {
        icon:
          view.outcome === 'passed'
            ? 'i-ph:seal-check text-devr-elements-icon-success'
            : 'i-ph:info text-devr-elements-textSecondary',
        title: qaHeadline(view.report),
        detail: view.summary,
      };
    case 'unavailable':
      return { icon: 'i-ph:info text-devr-elements-textTertiary', title: view.reason };
  }

  return null;
}

const CheckRow = memo(({ result }: { result: QaCheckResult }) => {
  const evidence = result.evidence;

  return (
    <li className="flex gap-2 py-1">
      <span className={classNames('mt-0.5 shrink-0 text-sm', STATUS_ICON[result.status])} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] text-devr-elements-textPrimary">
          <span className="sr-only">{result.status === 'skipped' ? 'Not checked' : result.status}: </span>
          {result.title}
        </div>
        {evidence ? (
          <dl className="mt-0.5 grid grid-cols-[auto_1fr] gap-x-2 text-[12px] text-devr-elements-textSecondary">
            <dt className="text-devr-elements-textTertiary">Did</dt>
            <dd className="min-w-0 break-words">{evidence.step}</dd>
            <dt className="text-devr-elements-textTertiary">Expected</dt>
            <dd className="min-w-0 break-words">{evidence.expected}</dd>
            <dt className="text-devr-elements-textTertiary">Saw</dt>
            <dd className="min-w-0 break-words">{evidence.observed}</dd>
            {evidence.consoleErrors.length > 0 && (
              <>
                <dt className="text-devr-elements-textTertiary">Errors</dt>
                <dd className="min-w-0 break-words font-mono text-[11.5px]">{evidence.consoleErrors.join(' · ')}</dd>
              </>
            )}
          </dl>
        ) : (
          result.note && <div className="text-[12px] text-devr-elements-textTertiary">{result.note}</div>
        )}
      </div>
    </li>
  );
});

export const QaReportCard = memo(() => {
  const view = useStore(qaView);
  const [open, setOpen] = useState(false);
  const top = lead(view);

  if (!top) {
    return null;
  }

  const report = view.status === 'fixing' || view.status === 'done' ? view.report : null;

  const results = report
    ? [...report.results].sort(
        (a, b) => ['failed', 'passed', 'skipped'].indexOf(a.status) - ['failed', 'passed', 'skipped'].indexOf(b.status),
      )
    : [];

  const finished = view.status === 'done' || view.status === 'unavailable';

  return (
    <section
      aria-label="App check"
      aria-live="polite"
      className="rounded-lg border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-3.5 py-3"
    >
      <div className="flex items-start gap-2.5">
        <span className={classNames('mt-0.5 shrink-0 text-base', top.icon)} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-medium text-devr-elements-textPrimary">{top.title}</div>
          {top.detail && <p className="mt-0.5 text-[12.5px] text-devr-elements-textSecondary">{top.detail}</p>}
          {results.length > 0 && (
            <button
              type="button"
              onClick={() => setOpen((value) => !value)}
              aria-expanded={open}
              className="mt-1.5 bg-transparent p-0 text-[12px] font-medium text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
            >
              {open ? 'Hide details' : 'Show what was checked'}
            </button>
          )}
          {open && results.length > 0 && (
            <ul className="mt-2 border-t border-devr-elements-borderColor pt-1.5">
              {results.map((result) => (
                <CheckRow key={result.id} result={result} />
              ))}
            </ul>
          )}
          {open && report && (
            <div className="mt-2 border-t border-devr-elements-borderColor pt-1.5">
              <div className="text-[12px] font-medium text-devr-elements-textSecondary">Not covered by this check</div>
              <ul className="mt-0.5 list-disc pl-4 text-[12px] text-devr-elements-textTertiary">
                {qaNotCovered(report).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
        {finished && (
          <button
            type="button"
            onClick={() => qaView.set({ status: 'idle' })}
            aria-label="Dismiss the app check"
            className="shrink-0 bg-transparent p-0.5 text-devr-elements-textTertiary hover:text-devr-elements-textPrimary"
          >
            <span className="i-ph:x text-sm" aria-hidden="true" />
          </button>
        )}
      </div>
    </section>
  );
});
