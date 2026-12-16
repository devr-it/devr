# Email

Devr sends a few emails: team invites, a welcome, "Forgot password?" links, security notices (password changed, access removed, role changed) and app invites. Email is optional. Without it every flow still works, and admins copy links by hand.

## How it sends

- **SMTP** when `SMTP_USER` and `SMTP_PASSWORD` are set. Defaults: `smtp.gmail.com`, port 465 (TLS from the start). Port 587 uses STARTTLS, and Devr refuses to sign in if the server does not offer it.
- Otherwise **Resend**, when `RESEND_API_KEY` is set (as a server variable or saved in Settings).
- Otherwise **not configured**: logged once, nothing fails.

The sender is `MAIL_FROM`. Without it, SMTP sends as `SMTP_USER` when that is an email address, else as `noreply@` your server's domain (from `PUBLIC_HOST` or `STUDIO_URL`). Resend sends as its test sender, which only reaches your own address until you verify a domain there.

Every email goes through an outbox table (`email_outbox`). Devr tries to send at once, after answering the request. A failure is retried later (after 1, 5, 30, 120 and 360 minutes, six tries in all). Each email has a dedupe key, so a retried callback or a double click sends it once. Bodies wait sealed with `TEAM_SECRET_KEY`, and they are wiped once the email is sent or given up on.

Admins see the transport, the sender and the last 20 emails (addresses masked) in **Settings → Account → Sending email**, with a "Send a test email to me" button. `/api/health` reports `email: true/false`.

## Example: Google Workspace

1. Create the user `noreply@example.com` in the Google Admin console (or use an existing account and add `noreply@example.com` as an alias).
2. Sign in as that user and turn on 2-Step Verification: <https://myaccount.google.com/signinoptions/two-step-verification>.
3. Create an app password at <https://myaccount.google.com/apppasswords> (name it "Devr"). Google shows 16 letters once.
4. Set the server variables:

   ```
   SMTP_USER=noreply@example.com
   SMTP_PASSWORD=<the 16-letter app password>
   MAIL_FROM=Devr <noreply@example.com>
   MAIL_REPLY_TO=support@example.com   # optional
   ```

   If app passwords are missing from the account page, a Workspace admin must allow 2-Step Verification for the organization (Admin console → Security → Authentication).
5. Restart Devr, open Settings → Account and press **Send a test email to me**.

Any other SMTP server works too: set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` and `SMTP_PASSWORD` to what it gives you.

Google Workspace accepts about 2,000 messages a day per user, which is plenty for these emails.

## DNS records

Without these, mail lands in spam or gets rejected. The values here are for Google Workspace; your mail provider lists its own. Add them where your domain's DNS is hosted.

| Record | Name | Value |
| --- | --- | --- |
| SPF (TXT) | `example.com` | `v=spf1 include:_spf.google.com ~all` |
| DKIM (TXT) | `google._domainkey.example.com` | The value from Admin console → Apps → Google Workspace → Gmail → **Authenticate email** → Generate new record (2048-bit), then press **Start authentication** once the record is live |
| DMARC (TXT) | `_dmarc.example.com` | `v=DMARC1; p=none; rua=mailto:dmarc@example.com` |

- Keep a single SPF record. If one exists, add `include:_spf.google.com` to it, and if Resend also sends for the domain, its `include:` too.
- Start DMARC at `p=none`, read the reports for a couple of weeks, then move to `p=quarantine`.

## Who gets what

| Email | To | Can be turned off |
| --- | --- | --- |
| Team invite, welcome, password reset, password changed, access removed, role changed, app invite | The person | No (essential) |

Optional emails have an unsubscribe link and `List-Unsubscribe` headers (one click, RFC 8058); everyone can change their choices in Settings → Account → Email.

## Forgot password

The sign-in page links to `/forgot`. It answers the same whether or not an account exists. A link lasts 30 minutes, works once, and only its hash is stored. Using it signs out every session and sends a "password changed" notice. Requests are limited to 3 an hour per address and 10 an hour per IP. Reset links an admin makes on the Team page keep working as before.

Links in emails use `PUBLIC_HOST`, never a request header a client could forge (falling back to the request's own host, then `STUDIO_URL`). The logo and the footer link in emails lead to your server as well.
