import { redactSecrets } from '~/utils/redact';

/*
 * Settings → Help: what the Studio reports about itself, and the
 * "Copy diagnostics" block people paste into a bug report. Shared by the
 * server (which fills it in) and the browser (which shows and copies it).
 * Never carries a key, a token or a password: only names, yes/no and statuses.
 */

export type HelpStatus = 'ok' | 'problem' | 'off';

export interface HelpCheck {
  id: 'database' | 'apphost' | 'appaddresses' | 'worker';
  label: string;
  status: HelpStatus;

  /** One plain sentence: what is true, and what to do when it is a problem. */
  detail: string;
}

export interface HelpProvider {
  name: string;
  configured: boolean;

  /** Admins only: where the key comes from. */
  source?: 'environment' | 'saved' | 'none';
}

export interface HelpConnection {
  label: string;
  connected: boolean;
  missing: string[];
}

export interface HelpError {
  at: string;
  source: string;
  message: string;
}

export interface HelpReport {
  /** Seen by a Devr Cloud customer: no keys, hosting or server errors, which are the platform's. */
  cloud?: boolean;
  version: string;
  commit: string;
  teamMode: boolean;
  isAdmin: boolean;
  checkedAt: string;
  checks: HelpCheck[];
  aiProviders: HelpProvider[];

  /** Admins only (null for everyone else). */
  connectors: { enabled: number; disabled: number } | null;
  hosting: HelpConnection[] | null;
  recentErrors: HelpError[] | null;

  /** The public source repository, where docs and bug reports live; null until it is published (DEVR_SOURCE_URL). */
  sourceUrl?: string | null;
}

export interface HelpClient {
  browser: string;
  studioUrl: string;
}

/** Where people read the docs and report problems. */
export function helpLinks(sourceRepoUrl: string) {
  return {
    docs: `${sourceRepoUrl}#readme`,
    teamMode: `${sourceRepoUrl}/blob/main/TEAM_MODE.md`,
    newBug: `${sourceRepoUrl}/issues/new?template=bug_report.yml`,
    issues: `${sourceRepoUrl}/issues`,
  };
}

/** A short browser name from a user agent: "Chrome 131 on macOS". */
export function describeBrowser(userAgent: string): string {
  const ua = userAgent || '';
  const pick = (pattern: RegExp) => ua.match(pattern)?.[1]?.split('.')[0];

  const browser =
    (pick(/Edg\/([\d.]+)/) && `Edge ${pick(/Edg\/([\d.]+)/)}`) ||
    (pick(/OPR\/([\d.]+)/) && `Opera ${pick(/OPR\/([\d.]+)/)}`) ||
    (pick(/Firefox\/([\d.]+)/) && `Firefox ${pick(/Firefox\/([\d.]+)/)}`) ||
    (pick(/Chrome\/([\d.]+)/) && `Chrome ${pick(/Chrome\/([\d.]+)/)}`) ||
    (pick(/Version\/([\d.]+).*Safari/) && `Safari ${pick(/Version\/([\d.]+).*Safari/)}`) ||
    'Unknown browser';

  const os = /Windows/.test(ua)
    ? 'Windows'
    : /iPhone|iPad/.test(ua)
      ? 'iOS'
      : /Mac OS X|Macintosh/.test(ua)
        ? 'macOS'
        : /Android/.test(ua)
          ? 'Android'
          : /Linux/.test(ua)
            ? 'Linux'
            : 'unknown system';

  return `${browser} on ${os}`;
}

const STATUS_WORD: Record<HelpStatus, string> = { ok: 'OK', problem: 'PROBLEM', off: 'off' };

/** Only the origin of an address: no paths, query strings or credentials. */
export function originOnly(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return 'unknown';
  }
}

/** One line of text, short enough for an issue, with anything secret-looking removed. */
function clean(text: string, max = 300): string {
  const single = text.replace(/\s+/g, ' ').trim();
  return redactSecrets(single.length > max ? `${single.slice(0, max)}…` : single);
}

/**
 * The "Copy diagnostics" block: Markdown for the bug report's Diagnostics
 * field. Redacted twice over: it is built only from names and statuses, and
 * the finished text still goes through redactSecrets.
 */
export function diagnosticsMarkdown(report: HelpReport, client: HelpClient): string {
  const lines: string[] = [
    '### Devr diagnostics',
    '',
    `- Version: ${report.version} (commit ${report.commit})`,
    `- Mode: ${report.teamMode ? 'team' : 'single person'}${report.isAdmin ? ', viewed by an admin' : ''}`,
    `- Browser: ${clean(client.browser, 120)}`,
    `- Studio URL: ${originOnly(client.studioUrl)}`,
    `- Checked: ${report.checkedAt}`,
    '',
    '#### Parts',
    ...report.checks.map((check) => `- ${check.label}: ${STATUS_WORD[check.status]} — ${clean(check.detail)}`),
  ];

  if (!report.cloud) {
    lines.push(
      '',
      '#### AI keys (present or not; values are never included)',
      ...(report.aiProviders.length > 0
        ? report.aiProviders.map(
            (provider) =>
              `- ${provider.name}: ${provider.configured ? 'yes' : 'no'}${
                provider.source && provider.source !== 'none' ? ` (${provider.source})` : ''
              }`,
          )
        : ['- none listed']),
    );
  }

  if (report.connectors) {
    lines.push('', '#### Connectors', `- ${report.connectors.enabled} on, ${report.connectors.disabled} off`);
  }

  if (report.hosting) {
    lines.push(
      '',
      '#### Hosting connections',
      ...report.hosting.map(
        (item) =>
          `- ${item.label}: ${item.connected ? 'connected' : `not connected${item.missing.length ? ` (missing: ${item.missing.join(', ')})` : ''}`}`,
      ),
    );
  }

  if (report.recentErrors) {
    lines.push('', `#### Recent server errors (${report.recentErrors.length}, newest first, redacted)`);

    if (report.recentErrors.length === 0) {
      lines.push('- none');
    } else {
      lines.push('```text');
      lines.push(...report.recentErrors.map((error) => `${error.at} [${error.source}] ${clean(error.message, 400)}`));
      lines.push('```');
    }
  }

  return redactSecrets(lines.join('\n'));
}
