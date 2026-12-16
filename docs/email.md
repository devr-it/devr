# Email

Devr sends a few emails: team invites, a welcome, "Forgot password?" links, security notices (password changed, access removed, role changed), app invites, and on Devr Cloud the billing notices. Email is optional. Without it every flow still works, and admins copy links by hand.

## How it sends

- **SMTP** when `SMTP_USER` and `SMTP_PASSWORD` are set. Defaults: `smtp.gmail.com`, port 465 (TLS from the start). Port 587 uses STARTTLS, and Devr refuses to sign in if the server does not offer it.
- Otherwise **Resend**, when `RESEND_API_KEY` is set (as a server variable or saved in Settings).
- Otherwise **not configured**: logged once, nothing fails.

Every email goes through an outbox table (`email_outbox`). Devr tries to send at once, after answering the request. A failure is retried later (after 1, 5, 30, 120 and 360 minutes, six tries in all). Each email has a dedupe key, so a retried webhook or a double click sends it once. Bodies wait sealed with `TEAM_SECRET_KEY`, and they are wiped once the email is sent or given up on.

Admins see the transport, the sender and the last 20 emails (addresses masked) in **Settings → Account → Sending email**, with a "Send a test email to me" button. On Devr Cloud, operators see the same, plus failures, on `/operator`. `/api/health` and `scripts/cloud-readiness.mjs` report `email: true/false`.

## Google Workspace: sending as noreply@devr.it

1. Create the user `noreply@devr.it` in the Google Admin console (or use an existing account and add `noreply@devr.it` as an alias).
2. Sign in as that user and turn on 2-Step Verification: <https://myaccount.google.com/signinoptions/two-step-verification>.
3. Create an app password at <https://myaccount.google.com/apppasswords> (name it "Devr"). Google shows 16 letters once.
4. Set the server variables:

   ```
   SMTP_USER=noreply@devr.it
   SMTP_PASSWORD=<the 16-letter app password>
   MAIL_FROM=Devr <noreply@devr.it>
   MAIL_REPLY_TO=support@devr.it   # optional
   ```

   If app passwords are missing from the account page, a Workspace admin must allow 2-Step Verification for the organization (Admin console → Security → Authentication).
5. Restart Devr, open Settings → Account and press **Send a test email to me**.

Google Workspace accepts about 2,000 messages a day per user, which is plenty for these emails.

## DNS records for devr.it

Without these, mail lands in spam or gets rejected. Add them where devr.it's DNS is hosted.

| Record | Name | Value |
| --- | --- | --- |
| SPF (TXT) | `devr.it` | `v=spf1 include:_spf.google.com ~all` |
| DKIM (TXT) | `google._domainkey.devr.it` | The value from Admin console → Apps → Google Workspace → Gmail → **Authenticate email** → Generate new record (2048-bit), then press **Start authentication** once the record is live |
| DMARC (TXT) | `_dmarc.devr.it` | `v=DMARC1; p=none; rua=mailto:dmarc@devr.it` |

- Keep a single SPF record. If one exists, add `include:_spf.google.com` to it, and if Resend also sends for the domain, its `include:` too.
- Start DMARC at `p=none`, read the reports for a couple of weeks, then move to `p=quarantine`.

## Who gets what

| Email | To | Can be turned off |
| --- | --- | --- |
| Team invite, welcome, password reset, password changed, access removed, role changed, app invite | The person | No (essential) |
| Plan started or renewed, plan ending or canceled, credit pack, refund, credits from Devr, low balance (20%) | Owner and admins (Cloud) | Yes, "Billing alerts" |
| Payment failed, out of credits | Owner and admins (Cloud) | No |
| Dispute opened, early fraud warning | `DEVR_OPERATOR_EMAILS` (Cloud) | No |

Low-balance and out-of-credits alerts go out once per period each, and again after the next renewal or top-up. Optional emails have an unsubscribe link and `List-Unsubscribe` headers (one click, RFC 8058); everyone can change their choices in Settings → Account → Email.

## Forgot password

The sign-in page links to `/forgot`. It answers the same whether or not an account exists. A link lasts 30 minutes, works once, and only its hash is stored. Using it signs out every session and sends a "password changed" notice. Requests are limited to 3 an hour per address and 10 an hour per IP. Reset links an admin makes on the Team page keep working as before.

Links in emails use `PUBLIC_HOST`, never a request header a client could forge (falling back to the request's own host, then `https://devr.it`).
