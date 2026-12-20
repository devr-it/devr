<div align="center">

<img src="./public/logo.svg" alt="Devr logo" width="96" height="96" />

# Devr

### Describe it. Devr builds it.

**The open-source app builder for your whole team.**<br />
Describe an app in plain words. Devr writes the brief, builds it, tests it, fixes it,<br />
and publishes it with real sign-in, a real database and file storage, on servers you own.

<p>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-C8471F?style=flat-square" /></a>
  <a href="https://github.com/devr-it/devr/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/devr-it/devr/ci.yml?branch=main&style=flat-square&label=CI" /></a>
  <a href="https://github.com/devr-it/devr/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/devr-it/devr?style=flat-square&color=16171D" /></a>
  <a href="https://github.com/devr-it/devr-desktop/releases/latest"><img alt="Desktop app" src="https://img.shields.io/github/v/release/devr-it/devr-desktop?style=flat-square&label=desktop&color=16171D" /></a>
  <img alt="Self-hosted with Docker" src="https://img.shields.io/badge/self--hosted-Docker-2496ED?style=flat-square&logo=docker&logoColor=white" />
  <a href="CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-2ea44f?style=flat-square" /></a>
</p>

<p>
  <a href="#-get-started-in-60-seconds"><b>🚀 Get started</b></a> ·
  <a href="#-features"><b>✨ Features</b></a> ·
  <a href="#-desktop-app"><b>💻 Desktop</b></a> ·
  <a href="#%EF%B8%8F-architecture"><b>🏗️ Architecture</b></a> ·
  <a href="https://github.com/devr-it/devr/discussions"><b>💬 Discussions</b></a>
</p>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/landing-dark.png" />
  <img src="./docs/assets/landing-light.png" alt="Devr: Describe it. Devr builds it." width="880" />
</picture>

</div>

<br />

## 💡 Why Devr?

Most AI builders hand you a pretty front end and leave the hard parts to you: users, passwords, a database, hosting,
and keeping the bill under control. **Devr ships the whole app.** And because it's MIT-licensed and self-hosted,
your team keeps the code, the data and the choice of AI.

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>🗣️ Anyone can build</h3>
      Made for product people, ops, founders and engineers alike. Type <i>"a leave tracker, managers approve"</i>
      and get a working app. No setup, no jargon, no questions you can't answer.
    </td>
    <td width="33%" valign="top">
      <h3>🧱 Real apps, not mockups</h3>
      Every app comes with sign-in, roles, a real database, file storage and invites, kept separate for test and live.
      No made-up sample data.
    </td>
    <td width="33%" valign="top">
      <h3>🔐 Yours to keep</h3>
      Run it on your own server with one command. Bring your own AI key. Every app can get its own GitHub repo and
      hosting project, so nothing is locked in.
    </td>
  </tr>
</table>

<br />

## ⚡ How it works

<table>
  <tr>
    <td align="center" width="25%">
      <h1>📝</h1>
      <b>1. Describe it</b><br />
      <sub>One rough sentence is enough</sub>
    </td>
    <td align="center" width="25%">
      <h1>🧭</h1>
      <b>2. Get a brief</b><br />
      <sub>Screens, data, roles and goals, written for you</sub>
    </td>
    <td align="center" width="25%">
      <h1>🛠️</h1>
      <b>3. Watch it build</b><br />
      <sub>A live preview that grows step by step, tested and fixed automatically</sub>
    </td>
    <td align="center" width="25%">
      <h1>🚢</h1>
      <b>4. Publish</b><br />
      <sub>One click: a live app with its own address</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="./docs/assets/home.png" alt="The Devr Studio: describe an app to start" width="880" />
</p>

<br />

## ✨ Features

<table>
  <tr>
    <td width="50%" valign="top">

#### 🧠 Builds like a senior team

- **Brief first.** A rough idea becomes a product brief, then a full build without back-and-forth.
- **Full-stack starters.** React + Node + Postgres, FastAPI, or front-end only, with a polished UI kit and your brand colour.
- **Reviewed sign-in built in.** The AI uses tested sign-in code instead of writing its own.
- **Plan or just build.** Talk an idea through first, or let it run.

</td>
    <td width="50%" valign="top">

#### ✅ Checks its own work

- **Automatic tester.** Every goal in the brief is checked in the running app; anything missing is reported and fixed.
- **Keeps going until it's done.** Builds continue on their own until every planned step is built.
- **Data stays clean.** Test runs restore the app's data afterwards.
- **Checkpoints.** Roll back to any earlier version.

</td>
  </tr>
  <tr>
    <td width="50%" valign="top">

#### 🎨 Edit visually

- **Click to change.** Point at anything in the preview and change its text, colours, spacing or images directly.
- **The Hub.** Skills, design systems and connectors your whole team reuses, in plain Markdown; add skill packs from GitHub in one click.
- **Command palette.** <kbd>⌘</kbd> <kbd>K</kbd> for everything, plus keyboard shortcuts and a welcome tour.
- **Light and dark**, equally polished.

</td>
    <td width="50%" valign="top">

#### 🚀 Publishes for real

- **Built-in backend.** Sign-in, users, roles, records, files and invites for every app.
- **Safe updates.** A publish that would delete data is blocked with a plain explanation, and every publish is backed up with one-click restore.
- **Own address per app.** `app.apps.yourcompany.com`, so apps never share cookies.
- **"Pick for me" hosting.** Or choose your own code host, server, database and storage per app.

</td>
  </tr>
  <tr>
    <td width="50%" valign="top">

#### 🤖 Any model, smart costs

- **Anthropic, OpenAI, Google, OpenRouter**, or local models through Ollama and LM Studio.
- **Auto routing.** Strong models where it matters, fast ones where it doesn't.
- **Prompt caching.** Each step of a build reuses the earlier ones where the model allows it, so long builds cost less.
- **Budgets.** Spend tracking, per-build limits and team budgets.

</td>
    <td width="50%" valign="top">

#### 👥 Made for teams

- **Accounts, invites and roles**, with shared projects and live presence.
- **Share and remix.** Share a link to an app; make it remixable so others can start from a copy of its code (never its data).
- **Connect people's tools.** Google Sheets, Slack and hundreds more through Nango; tokens never reach the app or the AI.
- **Security log** and encrypted keys.

</td>
  </tr>
</table>

<p align="center">
  <img src="./docs/assets/settings.png" alt="Devr settings: choose your AI service and who pays for it" width="880" />
</p>

<br />

## 🆚 How it compares

|                                             |       **Devr**        | Closed hosted builders | Other open-source builders |
| ------------------------------------------- | :-----------------------: | :--------------------: | :------------------------: |
| Runs on your own server                     |   ✅ one Docker command   |           ❌           |         ✅ usually         |
| Bring your own AI provider and key          | ✅ including local models |           ❌           |         ✅ usually         |
| Team accounts, roles, shared projects       |        ✅ built in        |    💰 on paid plans    |   ➖ mostly single-user    |
| Published apps get sign-in, database, files |        ✅ built in        |   ✅ on vendor cloud   |     ➖ bring your own      |
| Tests and fixes its own work                |   ✅ against the brief    |       ➖ varies        |         ➖ varies          |
| Each app can get its own repo and hosting   |            ✅             |       ➖ varies        |       ➖ code export       |
| License                                     |          **MIT**          |      Proprietary       |           Varies           |

<br />

## 🚀 Get started in 60 seconds

**On any machine with [Docker](https://docs.docker.com/get-docker/)** (about 4 GB of memory for the first build):

```bash
curl -fsSL https://raw.githubusercontent.com/devr-it/devr/main/install.sh | sh
```

That's it. The installer checks Docker, downloads Devr, creates a `.env` with random secrets (it never overwrites
existing ones), starts everything and prints the address and a one-time setup code. Then:

1. 🌐 **Open** http://localhost:5173 and create the admin account with the setup code.
2. 🔑 **Paste an AI key** (OpenRouter recommended; Anthropic and OpenAI work directly too) and press **Test key**.
3. ✍️ **Describe an app**, watch it build, press **Publish**. Published apps live at http://localhost:8080.

### Or deploy it on Railway

No server or terminal needed. You pay Railway for hosting.

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template/devr?utm_medium=integration&utm_source=button&utm_campaign=devr)

When all the services are running, open the **studio** service in Railway, copy `SETUP_CODE` from its **Variables**, then
open the studio's public address and create the admin account with it. More in
[TEAM_MODE.md → Deploy on Railway](TEAM_MODE.md#deploy-on-railway).

<details>
<summary><b>More install options</b></summary>

<br />

- **Already have the source?** Run `./install.sh` inside it, or `docker compose up -d --build` once `.env` exists.
- **Connect people's tools** (Google Sheets, Slack, ...): `./install.sh --with-connections` also runs Nango. See
  [Connect people's tools](TEAM_MODE.md#connect-peoples-tools).
- **Day to day:** `docker compose stop`, `docker compose up -d`, `docker compose logs -f`.

Keys you save in the browser are encrypted in your database with `TEAM_SECRET_KEY`; keep `.env` safe.

To send invites, password resets and notices by email, set SMTP (a Google Workspace app password works) or a
Resend key: see [docs/email.md](docs/email.md), which also lists the SPF, DKIM and DMARC records.

To let people sign in with **Continue with Google** or **Continue with GitHub** (members and invited people only,
never strangers), set the client id and secret for each provider: see [docs/sign-in.md](docs/sign-in.md).

</details>

<details>
<summary><b>Run from source (for contributors)</b></summary>

<br />

Requirements: Node 22.18 or later (24 recommended) and pnpm.

```bash
pnpm install
cp .env.example .env.local
pnpm run dev
```

PostgreSQL is optional:

- **With it** (accounts, shared projects, publishing): `createdb devr`, then set `DATABASE_URL` and `TEAM_SECRET_KEY` in
  `.env.local`. Open the app and the setup page walks you through the rest.
- **Without it:** remove `DATABASE_URL` from `.env.local`. Devr runs in [solo mode](#solo-mode).

See [CONTRIBUTING.md](CONTRIBUTING.md) for the checks to run before a pull request.

</details>

### Put it on a domain (HTTPS)

For anything beyond your own computer, give Devr a domain and HTTPS. Browsers only run
[in-browser previews](#previews-devr-sandboxes-or-in-browser) over HTTPS (or on `localhost`), and sign-in is only
private over HTTPS.

1. Point two names at your server, for example `devr.example.com` (Devr itself) and `apps.example.com` (the apps you
   publish), and open ports 80 and 443. Keep 5173 and 8080 closed to the internet.
2. **New install:** let the installer run [Caddy](https://caddyserver.com) in front, which gets and renews the
   certificates by itself:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/devr-it/devr/main/install.sh | \
     DEVR_URL=https://devr.example.com DEVR_APPS_URL=https://apps.example.com sh -s -- --with-https
   ```

   **Already installed:** set these in `.env`, then run `./install.sh --with-https`:

   ```bash
   STUDIO_URL=https://devr.example.com
   APP_HOST_URL=https://apps.example.com
   ALLOWED_HOSTS=devr.example.com
   PUBLIC_HOST=devr.example.com
   ```

**Already have a reverse proxy?** Leave out `--with-https` and send the two names to ports 5173 and 8080. It must pass
on the original `Host` header and set `X-Forwarded-Proto`. With your own Caddy that is all of it:

```caddyfile
devr.example.com {
	reverse_proxy localhost:5173
}

apps.example.com {
	reverse_proxy localhost:8080
}
```

To give every published app its own address (`orders.apps.example.com`), which keeps apps from different people apart,
see [Give each app its own address](TEAM_MODE.md#give-each-app-its-own-address).

### Previews: Devr Sandboxes or in-browser

While you build, the app runs in one of two places:

|                | In-browser (default)                                                   | Devr Sandboxes                                            |
| -------------- | ---------------------------------------------------------------------- | --------------------------------------------------------- |
| Where it runs  | Inside each person's browser tab                                       | In its own container on a Linux server you control        |
| Setup          | None, but Devr must be open over HTTPS or on `localhost`               | Run the sandbox runner: [docs/sandboxes.md](docs/sandboxes.md) |
| What it runs   | JavaScript and Node                                                    | Any stack: Node, Python, Postgres                         |
| Browsers       | A recent Chrome, Edge or Firefox                                       | Any                                                       |
| Needs          | Access to StackBlitz's servers; see its [terms](https://webcontainers.io/enterprise) for commercial use | `SANDBOX_RUNNER_URL`, `SANDBOX_RUNNER_SECRET` and team mode |

Devr uses sandboxes as soon as both variables are set, and in-browser previews otherwise.

### Solo mode

Without `DATABASE_URL`, Devr runs for one person: no accounts and no setup page. Projects stay in your browser's
storage, AI keys come from `.env.local` or Settings, and previews are in-browser. Sharing, publishing, email and Devr
Sandboxes need a database. Solo mode has no sign-in, so run it only on your own computer.

### Update

With Docker: `git pull && docker compose up -d --build`. From source: `git pull && pnpm install && pnpm run build`, then
restart. Your projects, accounts and settings stay.

<br />

## 💻 Desktop app

Devr in its own window, able to open and save folders on your computer. On first launch, enter your team's Devr
address.

<p align="center">
  <a href="https://github.com/devr-it/devr-desktop/releases/latest/download/Devr-mac-arm64.dmg"><img src="https://img.shields.io/badge/macOS-Apple%20silicon-000000?style=for-the-badge&logo=apple&logoColor=white" alt="Download for macOS, Apple silicon" /></a>
  &nbsp;
  <a href="https://github.com/devr-it/devr-desktop/releases/latest/download/Devr-mac-x64.dmg"><img src="https://img.shields.io/badge/macOS-Intel-555555?style=for-the-badge&logo=apple&logoColor=white" alt="Download for macOS, Intel" /></a>
  &nbsp;
  <a href="https://github.com/devr-it/devr-desktop/releases/latest/download/Devr-win-x64.exe"><img src="https://img.shields.io/badge/Windows-x64-0078D4?style=for-the-badge&logo=windows&logoColor=white" alt="Download for Windows" /></a>
</p>

<br />

## 🏗️ Architecture

```mermaid
flowchart LR
    team(["👩‍💻 Your team"]) --> studio["🧠 Studio (app/)"]
    users(["🙋 App users"]) --> apphost["🌐 App host (apphost/)"]
    studio -- "projects, publishes, jobs" --> db[("🐘 Postgres")]
    worker["⚙️ Worker (worker/)"] -- "picks up jobs" --> db
    worker -- "repo, project and database per app" --> cloud["☁️ GitHub · Railway"]
    apphost --> db
```

|     | Service                 | What it does                                                                                                          |
| :-: | ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 🧠  | **Studio** `app/`       | The builder: chat, brief, live preview, projects, Hub, team and publishing.                                            |
| 🌐  | **App host** `apphost/` | Serves published apps and their built-in backend (users, sessions, records, files, invites), each on its own address. |
| ⚙️  | **Worker** `worker/`    | Runs background jobs: provision, publish, redeploy, roll back, domains, archive.                                      |
| 💻  | **Desktop** `desktop/`  | The macOS and Windows app. See [desktop/README.md](desktop/README.md).                                                |

All services share one Postgres database. Provider keys never reach the browser or the AI. More detail in
[TEAM_MODE.md](TEAM_MODE.md) (setup, settings, security) and [PROJECT.md](PROJECT.md).

<br />

## 🤝 Contributing

Contributions are welcome, from typo fixes to new hosting providers.

- 📖 Start with [CONTRIBUTING.md](CONTRIBUTING.md) and issues labelled
  [`good first issue`](https://github.com/devr-it/devr/labels/good%20first%20issue).
- 💬 Ideas and questions go in [Discussions](https://github.com/devr-it/devr/discussions).
- 🛡️ Report security problems privately as described in [SECURITY.md](SECURITY.md).
- 🤗 Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

<br />

## ⭐ Support Devr

If Devr saves your team time, **star the repo**. It helps more teams find it.

<a href="https://star-history.com/#devr-it/devr&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=devr-it/devr&type=Date&theme=dark" />
    <img alt="Star history" src="https://api.star-history.com/svg?repos=devr-it/devr&type=Date" width="600" />
  </picture>
</a>

<br />

## 📄 License

[MIT](LICENSE). See also [NOTICE](NOTICE). The in-browser preview uses the
[WebContainers API](https://webcontainers.io/enterprise), which has its own terms for commercial use.

<div align="center">
<br />
<img src="./public/logo.svg" alt="" width="32" height="32" />
<br />
<sub><b>Devr</b> · Describe it. Devr builds it.</sub>
</div>
