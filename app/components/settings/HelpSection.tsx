import { cloudExtension } from '@devr/cloud/extension';
import { useCallback, useEffect, useState } from 'react';
import { Group, quietButton, Row, SectionHeader, secondaryButton, StatusPill, type StatusTone } from './ui';
import { useCloudEdition } from '~/components/team/StudioRail';
import { LocalDateTime } from '~/components/ui/TimeAgo';
import { describeBrowser, diagnosticsMarkdown, helpLinks, type HelpReport, type HelpStatus } from '~/lib/team/help';
import { isAdminRole } from '~/lib/team/roles';
import type { SettingsAccount } from '~/routes/settings';
import { userMessage } from '~/utils/userMessage';

/*
 * Settings → Help (everyone): what version this is, whether each part of
 * Devr answers, and a "Copy diagnostics" block for bug reports. Admins
 * also see connectors, hosting connections and recent server errors. On Devr
 * Cloud people see whether Devr works and how to write to support; keys and
 * servers are the platform's.
 */

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; report: HelpReport };

const TONE: Record<HelpStatus, StatusTone> = { ok: 'good', problem: 'bad', off: 'neutral' };
const WORD: Record<HelpStatus, string> = { ok: 'Working', problem: 'Needs attention', off: 'Not in use' };

function useClient() {
  const [client, setClient] = useState({ browser: 'Unknown browser', studioUrl: '' });

  useEffect(() => {
    setClient({ browser: describeBrowser(navigator.userAgent), studioUrl: window.location.origin });
  }, []);

  return client;
}

export default function HelpSection({ account }: { account: SettingsAccount | null }) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  const client = useClient();
  const cloud = useCloudEdition();
  const support = cloud ? cloudExtension.supportEmail : null;

  const load = useCallback(() => {
    let cancelled = false;
    setState({ status: 'loading' });

    fetch('/api/help', { headers: { Accept: 'application/json' } })
      .then(async (response) => {
        const data = (await response.json().catch(() => ({}))) as HelpReport & { error?: string };

        if (!response.ok || !Array.isArray(data.checks)) {
          throw new Error(data.error || 'Could not check the Studio.');
        }

        if (!cancelled) {
          setState({ status: 'ready', report: data });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({ status: 'error', message: userMessage(error, 'Could not check the Studio.') });
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => load(), [load]);

  const copy = async (report: HelpReport) => {
    const text = diagnosticsMarkdown(report, client);

    try {
      await navigator.clipboard.writeText(text);
      setCopied('copied');
    } catch {
      setCopied('failed');
    }

    window.setTimeout(() => setCopied('idle'), 2500);
  };

  const report = state.status === 'ready' ? state.report : null;

  // Docs and bug reports live with the public source; until it is published there is nowhere to link.
  const links = report?.sourceUrl ? helpLinks(report.sourceUrl) : null;

  return (
    <>
      <SectionHeader
        title="Help"
        description={
          cloud
            ? 'Is everything working? Check here first. If something is wrong, write to us.'
            : 'Is everything working? Check here first. To report a problem, copy the diagnostics and paste them into a bug report: they say which version you run and what answers, never your keys.'
        }
      />

      <Group
        title="Report a problem"
        action={
          <button
            type="button"
            className={secondaryButton}
            disabled={!report}
            onClick={() => (report ? copy(report) : undefined)}
          >
            <span aria-hidden="true" className={copied === 'copied' ? 'i-ph:check' : 'i-ph:copy'} />
            {copied === 'copied' ? 'Copied' : cloud ? 'Copy details' : 'Copy diagnostics'}
          </button>
        }
      >
        {support ? (
          <Row
            label="Write to us"
            description={`Email ${support}. Say what you did and what you saw, and paste the copied details below your message.`}
          >
            <a className={quietButton} href={`mailto:${support}`}>
              Email support
            </a>
          </Row>
        ) : links ? (
          <>
            <Row
              label="Open a bug report"
              description="Paste the diagnostics into the Diagnostics box. Describe what you did and what you saw in your own words."
            >
              <a className={quietButton} href={links.newBug} target="_blank" rel="noopener noreferrer">
                Report a bug <span aria-hidden="true" className="i-ph:arrow-up-right" />
              </a>
            </Row>
            <Row label="Read the docs" description="Install, team mode, publishing and settings.">
              <a className={quietButton} href={links.docs} target="_blank" rel="noopener noreferrer">
                Docs <span aria-hidden="true" className="i-ph:arrow-up-right" />
              </a>
              <a className={quietButton} href={links.issues} target="_blank" rel="noopener noreferrer">
                Known issues <span aria-hidden="true" className="i-ph:arrow-up-right" />
              </a>
            </Row>
          </>
        ) : (
          <Row
            label="Send it to your admin"
            description="Copy the diagnostics and send them with what you did and what you saw, in your own words."
          />
        )}
        {copied === 'failed' ? (
          <p role="alert" className="px-5 pb-4 text-[13px] text-red-600 dark:text-red-400">
            Your browser did not allow copying. {cloud ? 'Open the details' : 'Select the diagnostics'} below and copy
            them by hand.
          </p>
        ) : null}
      </Group>

      {state.status === 'loading' ? (
        <p role="status" className="py-6 text-[14px] text-devr-elements-textSecondary">
          Checking…
        </p>
      ) : state.status === 'error' ? (
        <div role="alert" className="py-6 text-[14px] text-devr-elements-textSecondary">
          {state.message}{' '}
          <button type="button" className={quietButton} onClick={load}>
            Try again
          </button>
        </div>
      ) : (
        <ReportView report={state.report} client={client} onRefresh={load} isAdmin={isAdminRole(account?.role)} />
      )}
    </>
  );
}

function ReportView({
  report,
  client,
  onRefresh,
  isAdmin,
}: {
  report: HelpReport;
  client: { browser: string; studioUrl: string };
  onRefresh: () => void;
  isAdmin: boolean;
}) {
  return (
    <>
      <Group
        title="This Studio"
        action={
          <button type="button" className={quietButton} onClick={onRefresh}>
            <span aria-hidden="true" className="i-ph:arrows-clockwise" /> Check again
          </button>
        }
      >
        <Row label="Version">
          <span className="text-[13px] tabular-nums text-devr-elements-textSecondary">
            {report.version} · {report.commit}
          </span>
        </Row>
        <Row label="Browser">
          <span className="text-[13px] text-devr-elements-textSecondary">{client.browser}</span>
        </Row>
        <Row label="Studio address">
          <span className="text-[13px] text-devr-elements-textSecondary">{client.studioUrl}</span>
        </Row>
      </Group>

      <Group
        title={report.cloud ? 'Is Devr working?' : 'Health'}
        description={report.cloud ? 'Checked just now.' : 'Each part of Devr, checked just now.'}
      >
        {report.checks.map((check) => (
          <Row key={check.id} label={check.label} description={check.detail}>
            <StatusPill tone={TONE[check.status]}>{WORD[check.status]}</StatusPill>
          </Row>
        ))}
      </Group>

      {report.cloud ? null : (
        <Group title="AI keys" description="Whether each AI service has a key. Keys themselves are never shown.">
          {report.aiProviders.map((provider) => (
            <Row
              key={provider.name}
              label={provider.name}
              description={
                provider.source === 'environment'
                  ? 'Set on the server.'
                  : provider.source === 'saved'
                    ? 'Saved in Devr.'
                    : undefined
              }
            >
              <StatusPill tone={provider.configured ? 'good' : 'neutral'}>
                {provider.configured ? 'Key present' : 'No key'}
              </StatusPill>
            </Row>
          ))}
        </Group>
      )}

      {report.connectors || report.hosting ? (
        <Group title="Connections" description="Admins only.">
          {report.connectors ? (
            <Row label="Connectors" description="Custom services and tools the AI can reach.">
              <span className="text-[13px] tabular-nums text-devr-elements-textSecondary">
                {report.connectors.enabled} on · {report.connectors.disabled} off
              </span>
            </Row>
          ) : null}
          {report.hosting?.map((item) => (
            <Row
              key={item.label}
              label={item.label}
              description={
                item.connected ? undefined : item.missing.length ? `Missing: ${item.missing.join(', ')}` : undefined
              }
            >
              <StatusPill tone={item.connected ? 'good' : 'neutral'}>
                {item.connected ? 'Connected' : 'Not connected'}
              </StatusPill>
            </Row>
          ))}
        </Group>
      ) : null}

      {report.recentErrors ? (
        <Group
          title="Recent server errors"
          description="The last 20, newest first, with keys and passwords removed. Admins only."
        >
          {report.recentErrors.length === 0 ? (
            <p className="px-5 py-4 text-[14px] text-devr-elements-textSecondary">No errors recorded.</p>
          ) : (
            <ol className="max-h-[320px] overflow-y-auto">
              {report.recentErrors.map((error, index) => (
                <li
                  key={`${error.at}-${index}`}
                  className="border-b border-devr-elements-borderColor px-5 py-3 last:border-b-0"
                >
                  <div className="text-[12px] text-devr-elements-textTertiary">
                    <LocalDateTime value={error.at} /> · {error.source}
                  </div>
                  <div className="mt-0.5 break-words font-mono text-[12.5px] text-devr-elements-textPrimary">
                    {error.message}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </Group>
      ) : null}

      {isAdmin || report.cloud || report.teamMode === false ? null : (
        <p className="px-1 pb-6 text-[13px] text-devr-elements-textSecondary">
          An admin sees more here: connections and recent server errors.
        </p>
      )}

      <details className="mb-8 px-1">
        <summary className="cursor-pointer text-[13px] font-medium text-devr-elements-textSecondary hover:text-devr-elements-textPrimary">
          {report.cloud ? 'Show the details to send' : 'Show the diagnostics text'}
        </summary>
        <pre
          aria-label={report.cloud ? 'Details' : 'Diagnostics'}
          className="mt-3 max-h-[360px] overflow-auto whitespace-pre-wrap rounded-[12px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-4 font-mono text-[12px] text-devr-elements-textPrimary"
        >
          {diagnosticsMarkdown(report, client)}
        </pre>
      </details>
    </>
  );
}
