/*
 * Devr's email look, written once: a centred card on a soft background, built
 * from tables with inline styles (what Gmail and Outlook render reliably),
 * with a dark-mode variant for clients that honour prefers-color-scheme and
 * neutral colours that survive clients that invert on their own.
 *
 * An email is a list of blocks. The same blocks produce the HTML and the
 * plain-text part, so the two never drift apart. Every value is escaped.
 */

export type EmailBlock =
  | { type: 'p'; text: string; strong?: string[] }
  | { type: 'button'; label: string; url: string }
  | { type: 'facts'; rows: [label: string, value: string][] }
  | { type: 'link'; label: string; url: string }
  | { type: 'small'; text: string };

export interface EmailContent {
  subject: string;

  /** The grey line inbox lists show after the subject. */
  preheader: string;
  heading: string;
  blocks: EmailBlock[];

  /** Optional mail: the one-click unsubscribe link and the preferences page. */
  unsubscribeUrl?: string | null;
  preferencesUrl?: string | null;

  /**
   * This Devr's own address, for the logo and the footer link. Left out: the address of the first
   * button, which leads back to this Devr. Set it when the button leads elsewhere or there is none.
   */
  siteUrl?: string | null;

  /** Why this person got the email, e.g. "You're receiving this because you're an admin of …". */
  reason?: string;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** Only http(s) links go into an email; anything else becomes "#". */
export function safeUrl(value: string): string {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : '#';
  } catch {
    return '#';
  }
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/** A paragraph with some phrases in bold (each is escaped; matched literally). */
function paragraphHtml(text: string, strong: string[] = []): string {
  let html = escapeHtml(text);

  for (const phrase of strong) {
    if (phrase) {
      const escaped = escapeHtml(phrase);
      html = html.split(escaped).join(`<strong style="color:#111111" class="devr-strong">${escaped}</strong>`);
    }
  }

  return html;
}

function blockHtml(block: EmailBlock): string {
  switch (block.type) {
    case 'p':
      return `<p style="margin:0 0 16px;font-size:15px;line-height:24px;color:#3a3a3c" class="devr-text">${paragraphHtml(block.text, block.strong)}</p>`;
    case 'button': {
      const url = escapeHtml(safeUrl(block.url));
      const label = escapeHtml(block.label);

      return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px"><tr>
<td align="center" bgcolor="#111111" style="border-radius:10px" class="devr-button-cell">
<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="${url}" style="height:44px;v-text-anchor:middle;width:240px" arcsize="22%" fillcolor="#111111" stroke="f"><center style="color:#ffffff;font-family:Arial,sans-serif;font-size:15px;font-weight:bold">${label}</center></v:roundrect><![endif]-->
<!--[if !mso]><!--><a href="${url}" target="_blank" style="display:inline-block;padding:12px 22px;font-family:${FONT};font-size:15px;font-weight:600;line-height:20px;color:#ffffff;text-decoration:none;border-radius:10px;background:#111111" class="devr-button">${label}</a><!--<![endif]-->
</td></tr></table>`;
    }
    case 'facts':
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;border-collapse:separate;border:1px solid #e5e5ea;border-radius:10px" class="devr-facts">${block.rows
        .map(
          ([label, value], index) =>
            `<tr><td style="padding:10px 14px;font-size:14px;line-height:20px;color:#6e6e73;${index ? 'border-top:1px solid #e5e5ea;' : ''}" class="devr-muted">${escapeHtml(label)}</td><td align="right" style="padding:10px 14px;font-size:14px;line-height:20px;color:#111111;font-weight:600;${index ? 'border-top:1px solid #e5e5ea;' : ''}" class="devr-strong">${escapeHtml(value)}</td></tr>`,
        )
        .join('')}</table>`;
    case 'link':
      return `<p style="margin:0 0 16px;font-size:13px;line-height:20px;color:#6e6e73;word-break:break-all" class="devr-muted">${escapeHtml(block.label)}<br><a href="${escapeHtml(safeUrl(block.url))}" style="color:#111111;text-decoration:underline" class="devr-link">${escapeHtml(block.url)}</a></p>`;
    default:
      return `<p style="margin:0 0 12px;font-size:13px;line-height:20px;color:#6e6e73" class="devr-muted">${escapeHtml(block.text)}</p>`;
  }
}

function blockText(block: EmailBlock): string {
  switch (block.type) {
    case 'p':
    case 'small':
      return block.text;
    case 'button':
      return `${block.label}:\n${safeUrl(block.url)}`;
    case 'facts':
      return block.rows.map(([label, value]) => `${label}: ${value}`).join('\n');
    default:
      return `${block.label}\n${safeUrl(block.url)}`;
  }
}

/** The origin the logo and footer link use, or null when the email names no address. */
function siteOrigin(content: EmailContent): string | null {
  const button = content.blocks.find((block) => block.type === 'button');
  const url = safeUrl(content.siteUrl ?? (button?.type === 'button' ? button.url : ''));

  return url === '#' ? null : new URL(url).origin;
}

export function renderEmail(content: EmailContent): RenderedEmail {
  const unsubscribe = content.unsubscribeUrl ? safeUrl(content.unsubscribeUrl) : null;
  const preferences = content.preferencesUrl ? safeUrl(content.preferencesUrl) : null;

  const site = siteOrigin(content);
  const siteName = site ? new URL(site).host : '';

  const footerLinks = [
    unsubscribe
      ? `<a href="${escapeHtml(unsubscribe)}" style="color:#6e6e73;text-decoration:underline" class="devr-muted">Unsubscribe</a>`
      : '',
    preferences
      ? `<a href="${escapeHtml(preferences)}" style="color:#6e6e73;text-decoration:underline" class="devr-muted">Email preferences</a>`
      : '',
    site
      ? `<a href="${escapeHtml(site)}" style="color:#6e6e73;text-decoration:underline" class="devr-muted">${escapeHtml(siteName)}</a>`
      : '',
  ].filter(Boolean);

  const html = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(content.subject)}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
<style>
  :root { color-scheme: light dark; supported-color-schemes: light dark; }
  @media (prefers-color-scheme: dark) {
    .devr-body, .devr-outer { background:#0b0b0d !important; }
    .devr-card { background:#1c1c1e !important; border-color:#2c2c2e !important; }
    .devr-heading, .devr-strong { color:#f5f5f7 !important; }
    .devr-text { color:#d1d1d6 !important; }
    .devr-muted { color:#98989d !important; }
    .devr-link { color:#f5f5f7 !important; }
    .devr-facts, .devr-facts td { border-color:#2c2c2e !important; }
    .devr-button-cell, .devr-button { background:#f5f5f7 !important; color:#111111 !important; }
  }
  @media only screen and (max-width:600px) { .devr-card-pad { padding:28px 22px !important; } }
</style>
</head>
<body style="margin:0;padding:0;background:#f4f4f5;-webkit-text-size-adjust:100%" class="devr-body">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(content.preheader)}&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f4f4f5" style="background:#f4f4f5" class="devr-outer">
<tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">
<tr><td style="padding:0 4px 18px">
${site ? `<a href="${escapeHtml(site)}" style="text-decoration:none"><img src="${escapeHtml(site)}/icon-512.png" width="36" height="36" alt="Devr" style="display:block;border:0;border-radius:9px;width:36px;height:36px"></a>` : `<span style="font-family:${FONT};font-size:17px;font-weight:700;color:#111111" class="devr-strong">Devr</span>`}
</td></tr>
<tr><td bgcolor="#ffffff" style="background:#ffffff;border:1px solid #e5e5ea;border-radius:16px;padding:36px 36px 24px;font-family:${FONT}" class="devr-card devr-card-pad">
<h1 style="margin:0 0 16px;font-family:${FONT};font-size:22px;line-height:30px;font-weight:700;letter-spacing:-0.01em;color:#111111" class="devr-heading">${escapeHtml(content.heading)}</h1>
${content.blocks.map(blockHtml).join('\n')}
</td></tr>
<tr><td style="padding:20px 8px 0;font-family:${FONT};font-size:12px;line-height:18px;color:#6e6e73" class="devr-muted">
${content.reason ? `<p style="margin:0 0 8px">${escapeHtml(content.reason)}</p>` : ''}
<p style="margin:0">${footerLinks.join(' &nbsp;·&nbsp; ')}</p>
<p style="margin:8px 0 0">Devr · Describe it. Devr builds it.</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  const footerText = [
    content.reason ?? '',
    unsubscribe ? `Unsubscribe: ${unsubscribe}` : '',
    preferences ? `Email preferences: ${preferences}` : '',
    site ? `Devr · ${site}` : 'Devr',
  ].filter(Boolean);

  const text = [content.heading, '', ...content.blocks.flatMap((block) => [blockText(block), '']), '--', ...footerText]
    .join('\n')
    .trim();

  return { subject: content.subject, html, text: `${text}\n` };
}
