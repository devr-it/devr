# Team mode

Team mode turns one Devr deployment into a shared workspace for a team:

- **Personal accounts.** Nobody can open the app without signing in. An admin invites people by link; each person sets their own password.
- **Shared projects.** Projects are saved in Postgres on the server, not in each browser. Every member sees and can edit every project, from any computer.
- **Ownership.** Each project records who created it (shown in the sidebar). Only the owner or an admin can delete a project.
- **Shared AI key.** An admin adds the AI key once, in the browser or on the server. Everyone uses it, nobody can see it.

Team mode turns on when `DATABASE_URL` is set. Without it, Devr runs for a single person: projects stay in the browser and there is no sign-in.

## First-run setup

The quickest way to run your own is `install.sh` (see the README): it starts Postgres, the Studio and the app host with Docker and generates the secrets.

On a fresh workspace (no admin yet) every page leads to **/setup**:

1. **Your account.** Creates the first admin and signs them in. This step only works while the workspace has no admin; the server checks that inside a locked database transaction, so two people can never both claim it. Afterwards the step is closed for good.
2. **AI model.** Anthropic is the default; OpenAI, Google Gemini and OpenRouter are optional. **Test key** makes one tiny request from the server (listing models) and says in plain words whether it worked. Tests are limited to 10 a minute per admin.
3. **Connections (optional).** Railway (token and workspace ID), GitHub token, Resend key. Each can be skipped.
4. **Done.**

After that, an admin who opens the Studio while no AI key is available anywhere is sent back to **/setup** (or can choose **Set up later**, which pauses this for 12 hours). Members are never sent there.

**Where keys live.** Keys saved in the browser are encrypted with `TEAM_SECRET_KEY` (AES-256-GCM, each bound to its name) in the `workspace_settings` table, and filled into the server environment for every request. **An environment variable always wins** over a saved key; such keys show as "Set on the server" and can't be changed in the browser. The browser never receives a saved key back, only "Saved · ends in 1a2b". Every change is in the security activity log. Admins can manage keys any time from **Team → Workspace keys** (`/workspace-keys`) or by revisiting `/setup`.

**Signed-out visitors** are asked to sign in, then continue to the page they opened. Signed-in people go straight to the Studio.

## Settings

| Variable | Required | What it does |
|---|---|---|
| `DATABASE_URL` | Yes | Postgres connection string. Tables are created on first start. |
| `TEAM_SECRET_KEY` | Yes, to save keys in the browser | 32+ random characters (`openssl rand -hex 32`). Encrypts keys and secrets in the database. Keep it: losing it means re-entering them. `install.sh` generates it. To change it, see "Rotating TEAM_SECRET_KEY" below. |
| `TEAM_SECRET_KEY_PREVIOUS` | Only while rotating | The key being replaced. Secrets are still read with it (never written) until `scripts/rotate-secret.mjs` has re-encrypted them. |
| `APP_HOST_URL` | For publishing | Public address of the app host service. With `APP_HOST_DOMAIN` it defaults to `https://<APP_HOST_DOMAIN>`. |
| `APP_HOST_DOMAIN` | Recommended | Gives each published app its own address: `https://<app>.<domain>` (Prod) and `https://<app>--dev.<domain>` (Dev), e.g. `apps.example.com`. Needs wildcard DNS and a wildcard certificate; set it on the Studio, the app host and the worker. Without it all apps share one origin, which is only for trusted apps. See "Give each app its own address". |
| `SETUP_CODE` | No | If set, creating the first admin also asks for this code, so nobody else can claim a public server first. `install.sh` generates and prints one. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | No | Create the first admin from the environment instead of the setup page. Used only while there are no accounts. |
| `ANTHROPIC_API_KEY` and other provider keys | No | Same as saving them in setup, but fixed on the server and taking priority. Any provider key from `.env.example` works. Providers with a key are switched on for everyone; all others are hidden. |
| `RAILWAY_API_TOKEN`, `RAILWAY_WORKSPACE_ID`, `GITHUB_TOKEN`, `RESEND_API_KEY` | No | Same as the optional connections in setup. |
| `MAIL_FROM` (or the older `DEVR_EMAIL_FROM`) | No | Sender of the emails Devr sends. With SMTP the default is `SMTP_USER`; see [docs/email.md](docs/email.md). With Resend: `Devr <onboarding@resend.dev>` (Resend's test sender, which only delivers to your own address until you verify a domain). |
| `NANGO_SERVER_URL`, `NANGO_SECRET_KEY`, `NANGO_CONNECT_URL` | No | Connections to people's tools in built apps (see "Connect people's tools"). Set on the Studio and the app host, or save them in Workspace keys. |
| `RAILWAY_API_TOKEN`, `RAILWAY_WORKSPACE_ID`, `GITHUB_TOKEN`, `RESEND_API_KEY` | No | Same as the optional connections in setup. With Railway and GitHub both connected, Publish gives each app its own hosting (see below). |
| `DEVR_GITHUB_ORG` | No | GitHub organization for app repositories. Default: `devr-it`. Can also be saved on the setup pages. |
| `DEVR_MAX_APPS` | No | Most apps with their own hosting the workspace may have at once (archived ones don't count). Default: 20. |
| `TEAM_DEFAULT_PROVIDER` | No | Provider new chats start on. Default: Anthropic when its key is set. |
| `TEAM_DEFAULT_MODEL` | No | Model new chats start on. Default for Anthropic: `auto`. |
| `ALLOWED_HOSTS` | When using a domain | Domain names the Studio is served on, comma separated. |
| `PUBLIC_HOST` | Optional | The one address people use (e.g. `studio.example.com`). Page loads on the Studio's other names (the platform address, `www.`, the names in `ALLOWED_HOSTS`) redirect there. Links in emails and sign-in callbacks use it too. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | No | Shows **Continue with Google** on the sign-in and invite pages (members and invited people only). Callback: `https://<PUBLIC_HOST>/auth/google/callback`. See [docs/sign-in.md](docs/sign-in.md). |
| `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET` | No | Shows **Continue with GitHub** the same way. Callback: `https://<PUBLIC_HOST>/auth/github/callback`. |

Changing `ADMIN_*` after the first admin exists does nothing; manage people from the **Team** page.

When running the server yourself (not with the provided Dockerfiles), also set `CLOUDFLARE_INCLUDE_PROCESS_ENV=true`. The server code runs inside Cloudflare's workerd runtime, and this setting is what passes environment variables through to it.

## Where your apps go

Admins choose where published apps go in **Settings → Where your apps go** (also linked from **Team**, and offered as a skippable step in first-run setup right after the AI key). Each app has four parts, each with its own provider:

| Part | Today | Coming soon |
|---|---|---|
| **Code** (where the code is kept) | Not kept outside Devr (default), GitHub | |
| **Runs on** | Devr app host (default), Railway | Vercel, Netlify, Google Cloud Run, Azure Container Apps, AWS App Runner, Render, Fly.io |
| **Database** | Devr built-in (default), Railway Postgres | Supabase, Neon, MongoDB Atlas, Cloud SQL |
| **Files** | Devr built-in (default) | Amazon S3, Cloudflare R2, Google Cloud Storage, Azure Blob Storage, Supabase Storage |

- **Presets** set all four parts at once: *Simple* (everything on Devr, recommended), *Devr, with code on GitHub*, and *Your own cloud on Railway* (code on GitHub, Railway server, its own Railway Postgres).
- **Connections** are the accounts behind the providers (GitHub, Railway). Each has a step-by-step guide with the exact links, the keys to paste (stored as encrypted workspace keys), and **Test connection**, which only reads (admins only, 10 tests a minute).
- **GitHub keeps code only; it doesn't run apps.** Code goes to an organization or the token's own account, either one private repository per app (a name pattern with `{app}`) or one shared repository with a folder per app (only that folder is changed), on the branch you choose. Devr never writes over a repository it didn't create for that app.
- **Per app:** the Publish panel shows *Publishing to: …*. The project owner or an admin can **Change** any part for that app, or go back to the workspace default. An app that already has its own Railway hosting stays on Railway when the workspace default changes.
- **Compatibility** is checked before publishing, in plain words: Railway needs the code on GitHub and its own database; Railway Postgres only works for apps on Railway; apps with their own Node or Python server need a server option such as Railway; PGlite data only lasts in the preview.
- Without a saved choice, a workspace that already had Railway and GitHub keys keeps using own hosting, exactly as before; otherwise Simple.
- `DEVR_STACK_PRESET` (`simple`, `devr-github` or `railway`) sets the default on the server and locks it in the browser.

Publishing to GitHub is done by the worker (job `github-export`), with the same file rules as own hosting: no `node_modules`, build output or `.env` files.

## Own hosting for published apps

When Railway (token and workspace ID) and GitHub are connected, **Publish** gives an app its own hosting the first time:

- a private GitHub repository `<org>/<app>`, with `main` (live) and `dev` (latest build);
- a Railway project `devr-<app>`, with `production` and `dev` environments;
- a Postgres database (MySQL, Mongo and Redis are also supported) with its own disk and password in each environment;
- the app service, deployed from the repository with a Railway address for each environment.

The Publish button shows the steps as they happen: *Creating your code repository → Setting up your database → Deploying → Live at …*. After that:

- every finished build turn is committed to `dev`;
- **Publish changes** merges `dev` into `main`, and the live app redeploys.

The app's page (**Apps → the app**) shows:

- the hosting status, the live and test addresses and the repository;
- recent deploys, with **Redeploy** and **Roll back**;
- custom domains, with the DNS records to add;
- **Archive**, which stops the app now and deletes its Railway project after 7 days. You can restore it until then. Deleting a project archives its app the same way.

Who can do what:

- Publishing, rolling back, domains and archiving: the project owner or an admin.
- Anyone who can see the project can see its status.
- Provider ids and keys never reach the browser or the AI. Every change is in the security activity log.

The work is done by the **worker** service (`worker/`). It needs the same `DATABASE_URL` and `TEAM_SECRET_KEY` as the Studio. Without Railway and GitHub keys, Publish works exactly as before, through the shared app host. When own hosting is on, the shared app host stays available in the Publish panel as an instant preview link.

Before the first Publish:

- **GitHub:** create the organization and give the token permission to create repositories in it.
- **Railway:** install Railway's GitHub app on the organization with access to all repositories.

## Connect people's tools

Apps built with Devr can work with the tools people already use: "Connect Google Sheets", "Connect Slack", HubSpot, Notion, Gmail, Airtable and hundreds more. Devr does not build sign-in for each tool; it uses [Nango](https://nango.dev), an open-source connection service. Nango's core is Elastic-licensed, so it always runs as **its own service** (your own containers, or Nango Cloud), never inside Devr's MIT code.

**What the person sees.** In a published app, a screen that needs a tool shows "Connect Google Sheets". Clicking it opens the tool's own sign-in in a small window; afterwards the app works with their sheet. People can see and disconnect their connections in the app. A *shared* connection (one team account, for dashboards or a shared inbox) is connected once by an admin of the app and used by everyone signed in to it.

**How it is kept safe.**

- Tokens live only in Nango. The app's pages, its code, its server and the AI never receive one. Every call goes app → app host → Nango → the tool; the app only names the tool and the path on the tool's API (full addresses, `..` and the headers Devr sets are refused).
- Whose account a call uses comes from the app host, never from the app: `<app>:<person>` for per-person connections (the person from their session in the app) or `<app>:shared`. One app never reaches another app's connections and one person never reaches another's; the app host re-checks Nango's answer too.
- An app can only use the tools it declares, with the scopes it declares (see below).
- Connecting and disconnecting are in the security activity (`app.connection_connect`, `app.connection_disconnect`).

**Set it up (admins).**

1. *Run Nango.* Either on your own server next to Devr: `./install.sh --with-connections` (or add the `nango` profile yourself: `docker compose --profile nango up -d`, with `NANGO_ENCRYPTION_KEY` (`openssl rand -base64 32`), `NANGO_DB_PASSWORD`, `NANGO_DASHBOARD_PASSWORD`, `NANGO_PUBLIC_URL` and `NANGO_CONNECT_URL` in `.env`). This starts `nango-server` (API and dashboard on port 3003, connect screen on 3009) with its own Postgres and Redis. Or use **Nango Cloud** (app.nango.dev) and run nothing.
2. *Give Devr the key.* **Workspace keys → Connections (Nango)**: Nango address (`http://nango-server:3003` with the Docker profile, `https://api.nango.dev` for Cloud), the secret key from Nango's *Environment settings*, and for self-hosting the connect screen address people's browsers reach (`http://<server>:3009`). **Test** lists the tools Nango has set up. The same names work as environment variables (`NANGO_SERVER_URL`, `NANGO_SECRET_KEY`, `NANGO_CONNECT_URL`) on the Studio and the app host, and win over saved keys.
3. *Add each tool in Nango* (Integrations): pick it from the catalogue and add your OAuth app's client id and secret for it. The tool's callback address is `<NANGO_PUBLIC_URL>/oauth/callback`. Google, Microsoft and Slack review apps that ask for sensitive access before they work for people outside your organization; start that early.

With Docker, `NANGO_PUBLIC_URL` must be an address the tools can send people back to (a public `https://` name in production). Keep `NANGO_ENCRYPTION_KEY`: it locks the stored tokens, and changing it loses every connection.

**How apps declare it.** The builder AI picks the tool from Nango's catalogue from what the person asks for, and writes:

```json
"connections": [
  { "provider": "google-sheet", "label": "Google Sheets", "scopes": ["https://www.googleapis.com/auth/spreadsheets"], "mode": "per-person" }
]
```

in `studio.backend.json` (front-end apps on the built-in backend) or `devr.json` (apps with their own server). `provider` is the Nango catalogue id; when your Nango integration uses another key, add `"integration": "<key>"`. `mode` is `per-person` (default) or `shared`.

- *Front-end apps* use the generated client: `connections.connect('google-sheet')`, `connections.request('google-sheet', { method, path, query, body })`, `connections.list()`, `connections.disconnect(...)`. These work in the Studio preview (Dev) and in the published app.
- *Apps with their own server* (the Full stack starter) call `connectionsFor(user).request(...)` from `server/connections.ts`; the browser uses `src/lib/connections.ts`. The server proves which app it is with `DEVR_APP_KEY`, which the worker sets (with `DEVR_CONNECTIONS_URL`) when it sets up or publishes the app's own hosting. The key is derived from `TEAM_SECRET_KEY` and names one app and one environment; after rotating `TEAM_SECRET_KEY`, publish such apps again. `APP_HOST_URL` must be reachable from those servers. In the in-browser preview these apps show "works once published".

## Day-to-day

- **Invite someone:** sidebar, then **Team**, then enter their email, then **Create invite link**. Send them the link. It works once and expires after 7 days.
- **Remove someone:** Team page, then **Remove access**. They are signed out immediately; their projects stay.
- **Forgotten password:** an admin opens Team, clicks **Reset password** next to the person and sends them the link. It works once, expires after 24 hours, and signs them out everywhere else.
- **Invite people to a published app:** Apps, open the app, **People**, enter their email and pick a role. With a Resend key they get an email; without one, copy the link Devr shows and send it yourself. The link works once, expires after 7 days, and signs them in to the app. Only the project owner or an admin can invite; invites can be sent again or cancelled, and all of it is in the security activity.
- **Make another admin:** Team page, then **Make admin**. The team always keeps at least one active admin.

## Security

- **Sign-in throttling:** 5 wrong passwords for one email from one network blocks that pair for 15 minutes; one network trying 30 times, or one email failing 50 times from anywhere, is also blocked. A password reset link clears the block.
- **Sessions:** Team page, then **Where you're signed in** lists every device with its IP and last activity. Sign out any of them, or all others at once. Changing your password signs out your other sessions. Admins can **Sign out** a member everywhere without removing access.
- **Security activity (admins):** sign-ins, failed and blocked sign-ins, invites, resets, access and role changes, session sign-outs and project deletions, with who, when and from which IP.
- **Headers:** every response carries `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options` / `frame-ancestors 'self'`, HSTS over HTTPS, and `Cache-Control: private, no-store` on pages and API answers.
- **Outgoing requests to addresses people type** (custom connectors, the git proxy, a self-hosted GitLab, importing a website's design) only go to the public internet: loopback, private networks (10/8, 172.16/12, 192.168/16, 100.64/10, fc00::/7), link-local and cloud metadata (169.254/16, fe80::/10), `localhost` and internal names (`.local`, `.internal`, `.railway.internal` ...) are refused, in every spelling of an IP address. Connectors are checked when saved and again on every request; where the runtime can resolve names, the resolved addresses are checked too, and every redirect is re-checked. A name can still change what it resolves to between the check and the request, so on servers with sensitive internal services also block those ranges for outgoing traffic at the network level.
- **Logs and error messages** go through secret redaction (`app/utils/redact.ts`; the app host has the same rules in `apphost/redact.mjs`): Anthropic, OpenAI, GitHub, payment-provider (`sk_`, `rk_` and `pk_` live and test), Resend, Google and Slack key shapes, `Bearer …` values, Railway tokens where named, passwords in connection strings and `key=value` pairs whose name says secret are replaced with `[REDACTED]`, in the Studio, the worker and the app host, and in short error answers the Studio sends.

## Rotating TEAM_SECRET_KEY

Do this if the key may have leaked, or on a schedule. No downtime is needed.

1. Generate a new key (`openssl rand -hex 32`). On the Studio, the app host and the worker, set `TEAM_SECRET_KEY` to the **new** key and `TEAM_SECRET_KEY_PREVIOUS` to the **old** one, and redeploy. Saved keys and secrets keep working (they are read with whichever key opens them); anything saved from now on uses the new key.
2. With the same variables and `DATABASE_URL`, run (Node 22.18+):
   ```sh
   node scripts/rotate-secret.mjs --dry-run   # counts what will change, writes nothing
   node scripts/rotate-secret.mjs             # re-encrypts everything in one transaction
   ```
   It re-encrypts workspace keys, custom connectors and project secrets. Rows already on the new key are skipped, so it is safe to run again. If a row opens with neither key, nothing is written (add `--skip-unreadable` to leave such rows as they are; they are listed).
3. Remove `TEAM_SECRET_KEY_PREVIOUS` everywhere and redeploy. Private file links of published apps signed with the old key stop working within an hour; apps fetch fresh ones.

## Give each app its own address

Set `APP_HOST_DOMAIN` (for example `apps.example.com`) and every published app gets its own origin:

| | Address |
|---|---|
| Prod | `https://<app>.apps.example.com/` |
| Dev | `https://<app>--dev.apps.example.com/` |
| The bare domain | `https://apps.example.com/`: a small landing page, the health check (`/healthz`) and the connections API for apps with their own server. Old addresses (`/<app>/...`, `/_dev/<app>/...`) answer `301` with the new address, keeping the rest of the path and the query. |

Both are single DNS labels under the domain, so one wildcard record and one wildcard certificate (`*.apps.example.com`) cover every app and both environments. The app host routes by the `Host` header and refuses any other host (`421`), except for `/healthz`. Your proxy must pass the original `Host` header (Railway and Caddy do by default).

Why: on a shared origin a published app's script can call another app's backend and the browser attaches that app's cookie (cookie paths are not a browser security boundary). With its own origin each app's session cookie is host-only (`__Host-studio_session`, `Path=/`, no `Domain`, `Secure`, `HttpOnly`, `SameSite=Lax`), so the browser never sends it to another app; the app host also ignores the cookie on calls another app's page makes (`Sec-Fetch-Site: same-site`). Service workers are allowed inside each app (they can only control that app's own origin) and never on the bare domain. Frames: still only Devr may show an app in a frame.

### Steps

1. **DNS.** At your DNS provider, add a wildcard record for the app host, plus the bare domain:
   - `*.apps.example.com` `CNAME` to the app host's address (on Railway, the target Railway shows when you add the domain, below), or an `A` record to your server's IP.
   - `apps.example.com` the same (`CNAME`, or `ALIAS`/`A` if your provider can't put a `CNAME` there).
   Check: `dig +short anything.apps.example.com` answers with your target.
2. **TLS certificate for `*.apps.example.com`.** Wildcard certificates need a DNS challenge (an HTTP challenge cannot prove a wildcard).
   - **Railway:** open the app host service (`studio-apps`) → Settings → Networking → Custom Domain, add `*.apps.example.com` and also `apps.example.com`. Railway supports wildcard domains: it shows the `CNAME` to create and a `_acme-challenge` `CNAME` for verification; add both at your DNS provider, and Railway issues and renews the wildcard certificate. (Keep a CDN proxy such as Cloudflare's orange cloud off for these records.)
   - **Docker / your own server:** see the Caddy example below.
3. **Settings.** Set `APP_HOST_DOMAIN=apps.example.com` on the **Studio**, the **app host** (`studio-apps`) and the **worker**, and the same `APP_HOST_URL` on all three. If apps were already published at another `APP_HOST_URL` (for example `https://studio-apps-production.up.railway.app`), keep that value: the app host treats that host like the bare domain, so old links on it redirect to the new addresses. On a new install use `APP_HOST_URL=https://apps.example.com` (or leave it unset: that is the default). Redeploy all three.
4. **Check.** Settings → Where your apps go → **App addresses** says "Each app has its own address", and Settings → Help shows "App addresses: OK". Open an app from Apps: its link is `https://<app>.apps.example.com/`.
5. **Tell your apps' users:** signed-in sessions don't move to the new addresses; people sign in again once. Data, files, users and invites are unchanged. Links and bookmarks to the old addresses redirect. Invite emails sent before the switch still work (they redirect too).

Custom domains: the shared app host does not serve apps on custom domains. Apps with their own hosting (Railway, "Own hosting for published apps" above) keep their own addresses and custom domains; this setting doesn't touch them.

### Caddy with a wildcard certificate (Docker)

Put Caddy in front of `docker-compose.yaml` with a DNS-provider module (wildcard certificates need the DNS challenge; build Caddy with your provider's module, e.g. `xcaddy build --with github.com/caddy-dns/cloudflare`, or use an image that includes it):

```yaml
# docker-compose.override.yaml
services:
  caddy:
    image: your-caddy-with-dns-module   # e.g. built with xcaddy --with github.com/caddy-dns/cloudflare
    restart: unless-stopped
    ports: ['80:80', '443:443']
    environment:
      CLOUDFLARE_API_TOKEN: ${CLOUDFLARE_API_TOKEN}   # a token that can edit DNS for example.com
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
  studio:
    environment:
      APP_HOST_DOMAIN: apps.example.com
      APP_HOST_URL: https://apps.example.com
  apphost:
    environment:
      APP_HOST_DOMAIN: apps.example.com
      APP_HOST_URL: https://apps.example.com
  worker:
    environment:
      APP_HOST_DOMAIN: apps.example.com
      APP_HOST_URL: https://apps.example.com
volumes:
  caddy-data:
```

```caddyfile
# Caddyfile
devr.example.com {
	reverse_proxy studio:5173
}

apps.example.com, *.apps.example.com {
	tls {
		dns cloudflare {env.CLOUDFLARE_API_TOKEN}
	}
	reverse_proxy apphost:8080
}
```

Simpler: put `APP_HOST_DOMAIN=apps.example.com` and `APP_HOST_URL=https://apps.example.com` in `.env` (`docker-compose.yaml` passes both to the Studio, the app host and the worker) and use only the `caddy` service above. Caddy passes the original `Host` header and sets `X-Forwarded-Proto: https`, which the app host needs.

To try it on one computer without DNS: `APP_HOST_DOMAIN=apps.localhost` and `APP_HOST_URL=http://apps.localhost:8080` (browsers send `*.localhost` to this computer). Apps are then at `http://<app>.apps.localhost:8080/`.

### Shared origin: only for trusted apps

Without `APP_HOST_DOMAIN` the app host serves every published app under one address (`<APP_HOST_URL>/<app>/`, Dev at `<APP_HOST_URL>/_dev/<app>/`), for self-hosting without wildcard DNS. Settings marks this mode "Shared origin — only for trusted apps". The app host keeps apps apart as far as one origin allows:

- **Sign-in:** each app's session cookie is scoped to its own path (`Path=/<app>/`, and `/_dev/<app>/` for Dev), `HttpOnly`, `SameSite=Lax`, and `Secure` everywhere except plain http on the same computer. Every backend query is limited to the app and environment the address names, so a session, record, file, user or invite of one app is never accepted by another (`apphost/tenancy.pg.test.mjs` checks this against a real database, in both modes).
- **Pages:** `Content-Security-Policy: frame-ancestors <Studio>; object-src 'none'; base-uri 'self'` (both modes) — only Devr may show an app in a frame, not other apps or sites — plus `X-Content-Type-Options: nosniff`.
- **Uploads:** only images (PNG, JPEG, GIF, WebP, AVIF) open in the browser; every other file downloads (`Content-Disposition: attachment`), with `nosniff` and a sandbox policy, so an uploaded file can never run as a page of the app host.
- **Service workers** may only be registered from inside an app's own path, never from the host root (where one would control every app).

What one origin cannot prevent: a published app's page script runs on the same origin as every other app. Cookie paths keep sessions apart for honest apps, but they are not a browser security boundary: a deliberately malicious app could call another app's backend (the browser attaches that app's cookie to same-origin requests to its path) or open its pages, and so act as a visitor who is signed in to both. Do not publish apps from people you do not trust on a shared-origin app host; give each app its own address (above).

## Things to know

- **Two people editing the same project at once:** the last save wins. Coordinate who is working on what.
- **"Delete all chats" and "Reset settings"** in Settings only delete your own projects, never teammates'.
- **Importing a backup** never overwrites a teammate's project; records that would are skipped.
- **The running preview of an app** still runs in each person's browser (WebContainers). Its commercial license terms apply to company use: https://webcontainers.io/enterprise

## Run locally

```sh
createdb devr_team
CLOUDFLARE_INCLUDE_PROCESS_ENV=true \
DATABASE_URL=postgres://localhost:5432/devr_team \
TEAM_SECRET_KEY=$(openssl rand -hex 32) \
pnpm run build && pnpm exec vite preview --port 5173
```

Open http://localhost:5173 and finish setup in the browser. Keep the same `TEAM_SECRET_KEY` between runs, or saved keys can't be read.

## Run with Docker

`docker-compose.yaml` runs the whole stack: `postgres` (data in the `postgres-data` volume), `studio` (port 5173) and `apphost` (port 8080), with health checks. It reads `POSTGRES_PASSWORD` and `TEAM_SECRET_KEY` from `.env`, which `install.sh` creates. Anything else in `.env` (provider keys, `TEAM_DEFAULT_MODEL`, ...) is passed to the Studio. On a server with a domain, set `STUDIO_URL`, `APP_HOST_DOMAIN` (each app its own address; wildcard DNS and certificate), `APP_HOST_URL` and `ALLOWED_HOSTS` in `.env` and put a reverse proxy with HTTPS in front. `./install.sh --with-https` runs Caddy for that (the `https` profile; see "Put it on a domain (HTTPS)" in the [README](README.md#put-it-on-a-domain-https)); for a certificate per app address, see the Caddy example in "Give each app its own address".

## Deploy on Railway

**The quick way:** the [Devr template](https://railway.com/new/template/devr?utm_medium=integration&utm_source=button&utm_campaign=devr) creates the Studio (`studio`), the app host (`apps`), the worker (`worker`) and Postgres, connected and with new random secrets. Then:

1. Copy `SETUP_CODE` from the **studio** service's Variables, open its public address and create the admin account.
2. Keep a safe copy of the studio's `TEAM_SECRET_KEY`: it protects the keys saved in Devr.
3. Don't rename the services: they find each other, and their Dockerfiles, by name.
4. Your own domain: add it to the studio service, then set the studio's `PUBLIC_HOST` to that name and `STUDIO_URL` on `apps` to its full address.

**By hand:**

The service builds `Dockerfile.railway` (set `RAILWAY_DOCKERFILE_PATH=Dockerfile.railway`). Health check path: `/api/health`.

1. Create a Railway project with a **Postgres** database and a service from this repo.
2. On the service, set `RAILWAY_DOCKERFILE_PATH=Dockerfile.railway`, `DATABASE_URL` to `${{Postgres.DATABASE_URL}}`, `TEAM_SECRET_KEY`, and optionally `SETUP_CODE` (the domain is public before setup is done).
3. Generate a public domain for the service, open it, and finish setup in the browser.
4. For publishing, add the app host as a second service (`studio-apps`) from the same repo with root directory `apphost/`, `DATABASE_URL`, `TEAM_SECRET_KEY` and `STUDIO_URL`. Give each app its own address: add the custom domains `*.apps.example.com` and `apps.example.com` to `studio-apps` (Railway verifies wildcard domains through DNS), then set `APP_HOST_DOMAIN=apps.example.com` (and `APP_HOST_URL`) on the Studio, `studio-apps` and the worker. Steps in "Give each app its own address".
