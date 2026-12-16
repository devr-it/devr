import { buildMessage, isValidAddress, maskAddressesIn, parseMailbox, type Mailbox } from './mime';
import { isLoopbackHost, sendSmtp, SmtpError, type SmtpConnect, type TlsMode } from './smtp';
import { publicDomain } from '~/lib/.server/team/public-origin';

/*
 * How Devr sends email, chosen from the server's environment:
 *
 * 1. SMTP when SMTP_USER and SMTP_PASSWORD are set (or SMTP_HOST is set
 *    explicitly, for a relay that needs no sign-in). Defaults suit Google
 *    Workspace: smtp.gmail.com, port 465 (TLS from the start); port 587 uses
 *    STARTTLS. SMTP_PASSWORD is a Google app password.
 * 2. Resend when RESEND_API_KEY is set (the server's variable or the
 *    workspace key saved on the Workspace keys page).
 * 3. Otherwise email is not configured: nothing is sent and every flow still
 *    works (an invite shows its link to copy, as before).
 *
 * Only names and presence leave this file; a password or key is never logged,
 * returned or shown.
 */

export const DEFAULT_SMTP_HOST = 'smtp.gmail.com';
export const DEFAULT_SMTP_PORT = 465;

/** Resend's shared sender works before a domain is verified there (the old default for app invites). */
export const RESEND_FALLBACK_FROM = 'Devr <onboarding@resend.dev>';

export type TransportKind = 'smtp' | 'resend' | 'none';

export interface OutgoingEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
}

export interface SendOutcome {
  ok: boolean;

  /** A short, safe description: never a credential, never a full address. */
  detail: string;

  /** True when sending the same message again cannot succeed. */
  permanent?: boolean;
}

export interface Transport {
  kind: TransportKind;
  from: Mailbox;
  replyTo: string | null;

  /** What admins see: "SMTP · smtp.gmail.com:465 (TLS)", "Resend", "Not configured". */
  label: string;

  /** Set when the settings are present but unusable (e.g. a bad MAIL_FROM). */
  problem: string | null;
  send(email: OutgoingEmail): Promise<SendOutcome>;
}

export interface TransportDeps {
  connect?: SmtpConnect;
  fetchImpl?: typeof fetch;
}

const text = (env: Record<string, unknown>, name: string) => {
  const value = env[name];
  return typeof value === 'string' ? value.trim() : '';
};

/** True when the value is set and not an example placeholder. */
function isSet(value: string): boolean {
  return value.length > 0 && !value.includes('your_') && !value.endsWith('_here');
}

export function smtpConfigured(env: Record<string, unknown>): boolean {
  return (
    (isSet(text(env, 'SMTP_USER')) && isSet(text(env, 'SMTP_PASSWORD'))) ||
    (isSet(text(env, 'SMTP_HOST')) && !text(env, 'SMTP_USER'))
  );
}

export function resendConfigured(env: Record<string, unknown>): boolean {
  return isSet(text(env, 'RESEND_API_KEY'));
}

/** Which transport the environment selects (presence only; no network). */
export function transportKind(env: Record<string, unknown>): TransportKind {
  if (smtpConfigured(env)) {
    return 'smtp';
  }

  return resendConfigured(env) ? 'resend' : 'none';
}

/** For /api/health and the readiness script: is email configured at all? */
export function emailConfigured(env: Record<string, unknown>): boolean {
  return transportKind(env) !== 'none';
}

export function smtpSettings(env: Record<string, unknown>) {
  const host = text(env, 'SMTP_HOST') || DEFAULT_SMTP_HOST;
  const portValue = Number(text(env, 'SMTP_PORT') || DEFAULT_SMTP_PORT);
  const port = Number.isInteger(portValue) && portValue > 0 && portValue < 65536 ? portValue : DEFAULT_SMTP_PORT;
  const wanted = text(env, 'SMTP_TLS').toLowerCase();

  const tls: TlsMode =
    wanted === 'implicit' || wanted === 'starttls' || wanted === 'none'
      ? (wanted as TlsMode)
      : port === 465
        ? 'implicit'
        : 'starttls';

  return { host, port, tls, user: text(env, 'SMTP_USER'), password: text(env, 'SMTP_PASSWORD') };
}

function senderFor(env: Record<string, unknown>, kind: TransportKind): { from: Mailbox | null; raw: string } {
  const configured = text(env, 'MAIL_FROM') || text(env, 'DEVR_EMAIL_FROM');
  const raw = configured || (kind === 'resend' ? RESEND_FALLBACK_FROM : defaultSender(env));

  return { from: parseMailbox(raw), raw };
}

/** Without MAIL_FROM: the account that signs in to the mail server, else noreply@ this server's domain. */
function defaultSender(env: Record<string, unknown>): string {
  const user = text(env, 'SMTP_USER');

  if (isValidAddress(user)) {
    return `Devr <${user}>`;
  }

  const domain = publicDomain(env);

  return domain ? `Devr <noreply@${domain}>` : '';
}

/** A failure as words safe to store and show: no addresses, no credentials, bounded length. */
export function sanitizeError(error: unknown, secrets: string[] = []): string {
  let message = error instanceof Error ? error.message : String(error ?? 'Unknown error');

  for (const secret of secrets) {
    if (secret.length >= 4) {
      message = message.split(secret).join('•••');
    }
  }

  return maskAddressesIn(message).replace(/\s+/g, ' ').slice(0, 300);
}

async function resendSend(
  apiKey: string,
  from: Mailbox,
  replyTo: string | null,
  email: OutgoingEmail,
  fetchImpl: typeof fetch,
): Promise<SendOutcome> {
  try {
    const response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: from.name ? `${from.name} <${from.address}>` : from.address,
        to: [email.to],
        subject: email.subject,
        html: email.html,
        text: email.text,
        ...(replyTo ? { reply_to: replyTo } : {}),
        ...(email.headers && Object.keys(email.headers).length ? { headers: email.headers } : {}),
      }),
    });

    if (response.ok) {
      return { ok: true, detail: `Resend ${response.status}` };
    }

    const body = (await response.text().catch(() => '')).slice(0, 300);

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        detail: /domain|testing emails|verify/i.test(body)
          ? 'Resend can only send to your own address until you verify a domain there.'
          : 'Resend did not accept the API key.',
      };
    }

    if (response.status === 422 || response.status === 400) {
      return { ok: false, permanent: true, detail: `Resend refused the email (${response.status}).` };
    }

    return { ok: false, detail: `Resend answered ${response.status}.` };
  } catch {
    return { ok: false, detail: 'Could not reach Resend.' };
  }
}

/** The transport the environment selects. Building it never touches the network. */
export function createTransport(env: Record<string, unknown>, deps: TransportDeps = {}): Transport {
  const kind = transportKind(env);
  const { from, raw } = senderFor(env, kind);
  const replyTo = text(env, 'MAIL_REPLY_TO') || null;

  // Only shown (nothing is sent without a usable sender).
  const fallbackFrom: Mailbox = { name: 'Devr', address: '' };

  const unusable = (problem: string): Transport => ({
    kind,
    from: from ?? fallbackFrom,
    replyTo,
    label: kind === 'smtp' ? 'SMTP' : 'Resend',
    problem,
    send: async () => ({ ok: false, detail: problem }),
  });

  if (kind === 'none') {
    return {
      kind,
      from: from ?? fallbackFrom,
      replyTo,
      label: 'Not configured',
      problem: null,
      send: async () => ({ ok: false, detail: 'Email is not configured on this server.' }),
    };
  }

  if (!from) {
    if (!raw) {
      return unusable('Set MAIL_FROM to the address Devr should send from, e.g. Devr <noreply@example.com>.');
    }

    return unusable(`MAIL_FROM is not a valid sender ("${raw.replace(/[^\x20-\x7e]/g, '').slice(0, 80)}").`);
  }

  if (kind === 'resend') {
    const apiKey = text(env, 'RESEND_API_KEY');

    return {
      kind,
      from,
      replyTo,
      label: 'Resend',
      problem: null,
      send: (email) => resendSend(apiKey, from, replyTo, email, deps.fetchImpl ?? fetch),
    };
  }

  const settings = smtpSettings(env);

  if (settings.tls === 'none' && !isLoopbackHost(settings.host)) {
    return unusable('SMTP_TLS=none is only allowed for a mail server on this machine.');
  }

  const tlsWord = settings.tls === 'implicit' ? 'TLS' : settings.tls === 'starttls' ? 'STARTTLS' : 'no TLS';

  return {
    kind,
    from,
    replyTo,
    label: `SMTP · ${settings.host}:${settings.port} (${tlsWord})`,
    problem: null,
    async send(email) {
      const connect = deps.connect ?? (await import('./socket')).workerdConnect;

      try {
        const data = buildMessage({
          from,
          to: email.to,
          replyTo,
          subject: email.subject,
          text: email.text,
          html: email.html,
          headers: email.headers,
        });

        const detail = await sendSmtp(
          {
            host: settings.host,
            port: settings.port,
            tls: settings.tls,
            user: settings.user || undefined,
            password: settings.password || undefined,
            clientName: from.address.split('@')[1] || 'localhost',
          },
          { from: from.address, to: email.to, data },
          connect,
        );

        return { ok: true, detail };
      } catch (error) {
        return {
          ok: false,
          permanent: error instanceof SmtpError ? error.permanent : false,
          detail: sanitizeError(error, [settings.password, settings.user]),
        };
      }
    },
  };
}
