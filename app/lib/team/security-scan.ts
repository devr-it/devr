import type { BackendConfig } from './backend-config';

/*
 * Security check for a release, run when it is published to Dev and enforced
 * before Prod. It scans the files that will be public (the built app) for
 * secrets, and the backend rules for risky access. Critical findings block
 * promotion; warnings are shown but do not block.
 */

export type FindingSeverity = 'critical' | 'warning';

export interface SecurityFinding {
  severity: FindingSeverity;
  rule: string;
  title: string;
  file?: string;
  line?: number;

  /** The match with most of it masked, so the report never repeats a secret. */
  excerpt?: string;
}

export interface SecurityReport {
  critical: number;
  warning: number;
  findings: SecurityFinding[];
  scannedFiles: number;
  checkedAt: string;
}

interface SecretRule {
  rule: string;
  title: string;
  severity: FindingSeverity;
  pattern: RegExp;
  check?: (match: string) => boolean;
}

function jwtRole(token: string): string | null {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(payload + '='.repeat((4 - (payload.length % 4)) % 4))) as { role?: unknown };

    return typeof json.role === 'string' ? json.role : null;
  } catch {
    return null;
  }
}

const SECRET_RULES: SecretRule[] = [
  { rule: 'anthropic-key', title: 'Anthropic API key', severity: 'critical', pattern: /sk-ant-[A-Za-z0-9_-]{20,}/g },
  {
    rule: 'openai-key',
    title: 'OpenAI API key',
    severity: 'critical',
    pattern: /\bsk-(?!ant-)(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/g,
  },
  {
    rule: 'stripe-secret',
    title: 'Stripe secret key',
    severity: 'critical',
    pattern: /\b[sr]k_live_[A-Za-z0-9]{16,}/g,
  },
  { rule: 'aws-key', title: 'AWS access key', severity: 'critical', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  {
    rule: 'github-token',
    title: 'GitHub token',
    severity: 'critical',
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/g,
  },
  { rule: 'slack-token', title: 'Slack token', severity: 'critical', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  {
    rule: 'private-key',
    title: 'Private key',
    severity: 'critical',
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g,
  },
  {
    rule: 'database-url',
    title: 'Database address with password',
    severity: 'critical',
    pattern: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis):\/\/[^:\s'"`/]+:[^@\s'"`]+@[^\s'"`]+/g,
  },
  {
    rule: 'supabase-service-role',
    title: 'Supabase service-role key (bypasses all row security)',
    severity: 'critical',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
    check: (match) => jwtRole(match) === 'service_role',
  },
  {
    rule: 'google-api-key',
    title: 'Google API key (fine only if restricted to your site in Google Cloud)',
    severity: 'warning',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
];

/**
 * The text with every secret the rules above recognise replaced by a
 * placeholder, and how many were removed. Remix uses it so a copied app never
 * carries the original's keys, even ones pasted into the code.
 */
export function redactSecrets(text: string): { text: string; removed: number } {
  let removed = 0;
  let output = text;

  for (const rule of SECRET_RULES) {
    output = output.replace(rule.pattern, (match) => {
      if (rule.check && !rule.check(match)) {
        return match;
      }

      removed++;

      return 'REMOVED_SECRET';
    });
  }

  return { text: output, removed };
}

const TEXT_FILE = /\.(?:m?js|cjs|css|html?|json|txt|map|svg|xml|webmanifest|env|ya?ml|md|csv|ts|tsx|jsx)$/i;
const MAX_SCAN_BYTES = 5 * 1024 * 1024;
const MAX_FINDINGS = 50;

function mask(value: string) {
  return value.length <= 8 ? '••••' : `${value.slice(0, 6)}…${'•'.repeat(6)}`;
}

function lineOf(text: string, index: number) {
  let line = 1;

  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
    }
  }

  return line;
}

export function scanFiles(files: { path: string; text: string }[]): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const seen = new Set<string>();

  const add = (finding: SecurityFinding) => {
    const key = `${finding.rule}:${finding.file}:${finding.excerpt ?? ''}`;

    if (!seen.has(key) && findings.length < MAX_FINDINGS) {
      seen.add(key);
      findings.push(finding);
    }
  };

  for (const file of files) {
    const name = file.path.split('/').pop() ?? file.path;

    if (/^\.env(?:\..+)?$/i.test(name) && !/\.example$/i.test(name)) {
      add({ severity: 'critical', rule: 'env-file', title: 'Environment file is published', file: file.path });
    }

    if (/\.map$/i.test(name)) {
      add({
        severity: 'warning',
        rule: 'source-map',
        title: 'Source map is published (anyone can read your original source code)',
        file: file.path,
      });
    }

    for (const rule of SECRET_RULES) {
      for (const match of file.text.matchAll(rule.pattern)) {
        if (rule.check && !rule.check(match[0])) {
          continue;
        }

        add({
          severity: rule.severity,
          rule: rule.rule,
          title: rule.title,
          file: file.path,
          line: lineOf(file.text, match.index ?? 0),
          excerpt: mask(match[0]),
        });
      }
    }
  }

  return findings;
}

const RULE_WORD = { create: 'add', update: 'change', delete: 'delete', read: 'read' } as const;

export function checkBackend(config: BackendConfig | null | undefined): SecurityFinding[] {
  if (!config) {
    return [];
  }

  const findings: SecurityFinding[] = [];

  for (const [name, collection] of Object.entries(config.collections)) {
    for (const op of ['update', 'delete'] as const) {
      if (collection.rules[op]?.includes('public')) {
        findings.push({
          severity: 'critical',
          rule: 'public-write',
          title: `Anyone, even signed out, can ${RULE_WORD[op]} any "${name}" record`,
          file: 'studio.backend.json',
        });
      }
    }

    if (collection.rules.create?.includes('public')) {
      findings.push({
        severity: 'warning',
        rule: 'public-create',
        title: `Anyone, even signed out, can add "${name}" records (fine for a contact form; spam is possible)`,
        file: 'studio.backend.json',
      });
    }

    if (collection.rules.read?.includes('public')) {
      findings.push({
        severity: 'warning',
        rule: 'public-read',
        title: `Anyone, even signed out, can read every "${name}" record`,
        file: 'studio.backend.json',
      });
    }
  }

  if (config.signup?.enabled !== false && config.signup?.firstUserRole) {
    findings.push({
      severity: 'warning',
      rule: 'first-user-role',
      title: `The first person to sign up on Prod becomes "${config.signup.firstUserRole}". Sign up yourself right after promoting.`,
      file: 'studio.backend.json',
    });
  }

  return findings;
}

export function buildReport(
  files: { path: string; bytes: Uint8Array }[],
  backend: BackendConfig | null | undefined,
): SecurityReport {
  const decoder = new TextDecoder('utf-8', { fatal: false });

  const texts = files
    .filter((file) => TEXT_FILE.test(file.path) || /(^|\/)\.env/.test(file.path))
    .map((file) => ({
      path: file.path,
      text: decoder.decode(
        file.bytes.byteLength > MAX_SCAN_BYTES ? file.bytes.subarray(0, MAX_SCAN_BYTES) : file.bytes,
      ),
    }));

  const findings = [...scanFiles(texts), ...checkBackend(backend)].sort((a, b) =>
    a.severity === b.severity ? 0 : a.severity === 'critical' ? -1 : 1,
  );

  return {
    critical: findings.filter((finding) => finding.severity === 'critical').length,
    warning: findings.filter((finding) => finding.severity === 'warning').length,
    findings,
    scannedFiles: texts.length,
    checkedAt: new Date().toISOString(),
  };
}

/** A prompt that asks Studio to fix the findings in the project's source. */
export function fixPrompt(report: SecurityReport) {
  const lines = report.findings.map(
    (finding) =>
      `- [${finding.severity}] ${finding.title}${finding.file ? ` (in published file ${finding.file}${finding.line ? `:${finding.line}` : ''})` : ''}`,
  );

  return [
    'The security check before Prod found these problems in the published app:',
    ...lines,
    '',
    'Fix them in the source. Secrets must never be in client code: remove them, rotate them, and move any call that needs a secret to a server or to the built-in backend. Tighten studio.backend.json rules where they are too open. Then tell me what you changed and anything I must do myself (for example rotating a leaked key).',
  ].join('\n');
}
