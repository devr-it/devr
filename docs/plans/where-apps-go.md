# Where your apps go: hosting, databases, files, and the commercial model

Status: plan for review · 2026-12-15 · owner: product + engineering

## 1. The promise

A person who has never heard of a database should publish a real app in one click,
and a team with its own cloud should be able to put every piece exactly where they want.
Both are true at the same time because **every choice has a safe default that already works**,
and every advanced choice is a guided, testable step, never an environment variable.

Three rules decide every screen below:

1. **Nothing to set up to start.** The default stack works on the first Publish.
2. **Always say what we recommend and why**, in one line, before showing alternatives.
3. **Test before trust.** Every connection has a Test button and a plain-language result; nothing is saved half-working.

## 2. The model: one app = four slots

Each app is a stack of four independent slots. By default Devr **picks** each app's stack for it ("Pick for me", section 2a);
a workspace can instead use one fixed default stack, and every app can change any slot.

| Slot | What it holds | Default (zero setup) | Stage 1 | Stage 2 | Stage 3 |
|---|---|---|---|---|---|
| **Code** | The app's source, history, review | Kept inside Devr (checkpoints) | GitHub (org or personal; repo per app or one repo + folder) | GitLab, Bitbucket | Azure DevOps |
| **Runs on** | Where the app is served | Devr app host | Railway | Vercel, Netlify, Dokploy, Coolify, Google Cloud Run, Azure Container Apps, AWS App Runner | Render, Fly, Kubernetes (Helm) |
| **Database** | People's saved data | Devr built-in database | Railway Postgres, MySQL, MongoDB | Supabase, Neon, MongoDB Atlas, database on Dokploy / Coolify | Google Cloud SQL, Azure Database for PostgreSQL, Amazon RDS, Render Postgres, Fly.io Postgres, PlanetScale/MySQL |
| **Files** | Uploads, images, documents | Devr built-in storage | Railway volume | Cloudflare R2, Amazon S3, Google Cloud Storage, Azure Blob, Supabase Storage | Any S3-compatible (MinIO, Backblaze) |

**Connections** are separate from slots: a Connection is a tested credential for one provider
(for example "Acme GitHub org", "Supabase – Acme"), owned by the workspace, encrypted, reusable by many apps.
Slots point at a Connection. Changing a credential never means editing apps.

### Presets (one click, after Pick for me)

| Preset | Code | Runs on | Database | Files | Who it is for |
|---|---|---|---|---|---|
| **Simple** | Devr | Devr | Devr | Devr | Anyone. Internal tools, prototypes, team apps |
| **Own cloud, one bill** | GitHub | Railway | Railway Postgres | Railway volume | Real products with a backend, one provider |
| **Serverless web** | GitHub | Vercel | Neon or Supabase | Cloudflare R2 | Public sites and SaaS front ends |
| **Your company cloud** | GitHub | Cloud Run / Azure Container Apps / App Runner | Cloud SQL / Azure PG / RDS | GCS / Blob / S3 | Teams with an existing cloud account and IT rules |
| **Code only** | GitHub | — | — | — | Teams whose engineers deploy themselves |

Presets are for teams that want one fixed stack for every app. The recommended choice, shown first and selected by
default, is **Pick for me** (section 2a), which chooses per app from what the app needs and what the workspace has connected:
with no connections it is Simple; with GitHub + Railway connected, apps with their own server go to "Own cloud, one bill", and so on.
The person can always pick another.

## 2a. Pick for me: the default (0 friction)

**What it does.** For each app, a deterministic recommender `recommendStack(appNeeds, connections)` returns one stack,
reasons in plain words, and up to two alternatives (`app/lib/team/stack-advice.ts`). Same inputs, same answer; no AI call.

**App needs** come from structured data only, never from keyword lists over what someone typed:

| Need | From the project files (the code that exists wins) | From the AI product brief (structured fields) |
|---|---|---|
| Own server: none / Node / Python | `package.json` (hono, express, fastify, koa), `requirements.txt` / `pyproject.toml` (fastapi, flask, django, uvicorn) | `stack.app` |
| Database and kind (relational / document) | drivers: pg, postgres, pglite, mysql2, mongoose, mongodb, psycopg, asyncpg, pymysql, motor...; `studio.backend.json` collections (built-in) | `stack.database` |
| File uploads | `studio.backend.json` `files`; multer, busboy, @aws-sdk/client-s3, python-multipart | `needs.uploads` |
| Sign-in / live updates | built-in backend, auth libraries; socket.io, ws, websockets | `needs.signIn`, `needs.realtime` |
| Public or internal, expected scale | `studio.backend.json` Devr-only sign-in means internal | `needs.audience` (internal / public), `needs.scale` (small / medium / large) |

The brief model now returns a `needs` object next to `stack`; both ride along in the brief document as a
`<!-- devr-brief {...} -->` comment, so Publish can read them back from the project's first request.

**Connections** are the workspace's tested connections, plus whether GitHub code settings are complete.

**How it decides** (data in one capability catalogue, `app/lib/team/stack-catalogue.ts`; the recommender only matches and scores):

1. Build every compute × database × files combination from the catalogue; drop any that can't run the app
   (`compatibilityProblems`: server type, websockets, built-in backend, database engine, who can reach the database, lasting disk for uploads).
   Company clouds and self-hosted platforms are only considered when their connection is in place.
2. Score fit: right shape (front end vs full app), internal tools on the zero-setup host, public traffic and large scale on platforms built for it,
   included features (sign-in, live updates), natural partners (Supabase or Neon with Vercel/Netlify), a bonus for a platform the team already connected.
3. Tie-breaks: **fewer providers** (−12 per extra account: "one bill"), **what is already connected**, **the compute's own cloud** for data and files.
4. **Never pick a coming-soon or unconnected provider as the final choice** while a ready one fits. When none fits
   (for example a FastAPI app with only Vercel connected), the pick is the best option that needs setup, marked not ready, with the reason:
   "The Devr app host only runs web apps that use Devr's built-in backend, not a Python (FastAPI) server.
   Vercel only runs front ends and short serverless functions... Connect Railway and GitHub to publish it on Railway."
5. Alternatives: the best option on each other host, ready ones first; ones that need setup are labelled "Needs setup".

**Capability catalogue** (what Pick for me knows):

| Provider | Good for | Avoid / notes |
|---|---|---|
| Devr app host | Front ends with the built-in backend; zero setup; internal tools | Own Node or Python servers |
| Railway | Full apps with their own server + Railway Postgres / MySQL / MongoDB / Redis + volumes, all in one project (one bill). Picked for own-server apps when Railway is connected | |
| Vercel, Netlify | Front ends and serverless functions; public traffic. Need an outside database (Supabase, Neon) | Never for long-running servers, websockets or FastAPI |
| Dokploy, Coolify | Full apps + databases on the team's own server (Docker); own infrastructure, low cost | Only when connected (server URL + API token) |
| Render, Fly.io | Container apps; managed Postgres (Fly: many regions) | |
| Google Cloud Run, Azure Container Apps, AWS App Runner | Containers in the company cloud, with Cloud SQL / Azure PG / RDS and GCS / Blob / S3 | Only when the company cloud is connected; App Runner has no websockets; no lasting disk, so uploads go to object storage |
| Supabase | Postgres + sign-in + storage + live updates; the database for Vercel/Netlify front ends | Isolation: a project per app, or a schema per app in a shared project for internal tools |
| Neon | Serverless Postgres, a branch per environment; good with Vercel | Front ends need a server or functions to reach it |
| MongoDB Atlas | Document data | |
| S3, R2, GCS, Azure Blob, Supabase Storage | Files; paired with the compute's own cloud when possible (R2: no download fees) | |

**Examples** (tested in `stack-advice.spec.ts`):

| App | Connected | Pick |
|---|---|---|
| Node server app | AWS, Railway, Supabase | Railway + Railway Postgres ("one account, one bill") |
| Front end with sign-in | Vercel, Supabase | Vercel + Supabase |
| FastAPI app | only Vercel | Not ready: connect Railway (Devr and Vercel can't run it) |
| Anything on the built-in backend | nothing | Simple (Devr app host) |

**Two modes** (Settings → Where your apps go → "When I publish"):

- **Pick for me automatically** (default): the Publish panel says "Devr picked: Railway (app + database), because your app has its own server", with Change.
- **Ask me, with a recommendation**: before an app's first publish, the panel shows the recommended stack with a one-line reason and
  one or two alternatives; one click ("Use this") saves it for the app, and Publish appears.

**Storage and precedence.** `workspace_hosting.choice` holds `{strategy: 'pick' | 'fixed', mode: 'auto' | 'ask'}`;
`project_hosting.choice` holds an app's own `'pick' | 'manual'` (null: follow the workspace). An app's own choice wins;
apps that chose slots before Pick for me count as manual. A new workspace starts on Pick for me; a workspace with a saved
default stack, Railway keys from before stacks, or `DEVR_STACK_PRESET` keeps its fixed stack until an admin switches.
An app already live on its own Railway hosting stays there until someone chooses otherwise (moving off asks for confirmation).

## 3. Every app gets its own database (isolation)

Isolation per app and per environment (Test and Live) is mandatory. How each database provider does it:

| Provider | Isolation unit | How Devr creates it | Cost note shown to the person |
|---|---|---|---|
| Devr built-in | Schema per app per environment in Devr's Postgres, own role, row limits | Automatic | Included |
| Railway Postgres | One Postgres service per environment inside the app's Railway project | Railway API (built) | About $5/month per app at low traffic |
| Supabase | **Choice, with recommendation:** (a) one Supabase project per app (strongest isolation, Supabase Auth/Storage usable, but each project after the free ones costs about $10/month); (b) one shared Supabase project, schema + role per app (cheap, Postgres-only features). Recommend (a) for public products, (b) for internal tools | Supabase Management API with an org access token: create project, wait for ready, read connection string; or create schema/role over SQL | Shown before creating |
| Neon | One Neon project per app; Test and Live as Neon branches | Neon API: create project, create branch per environment | Generous free tier; shown |
| MongoDB Atlas | Database + user per app in one cluster (or cluster per app on paid tiers) | Atlas Admin API | Shown |
| Cloud SQL / Azure PG / RDS | Database + role per app inside one managed instance the company already has | SQL over a connection the admin provides | Company's own bill |

Rules for every database provider: credentials are generated per app and environment, injected only as
`DATABASE_URL` (or the provider's documented variables) into the app's compute, never shown to the AI,
rotated on request, and deleted when the app is deleted (after the 7-day archive window).
Migrations run on deploy from the app's code; preview keeps PGlite so building never waits for a cloud database.

## 4. Compatibility is checked, not discovered

Before Publish, Devr checks the stack against the app and explains any problem in one line with a fix:

- FastAPI or any long-running server needs container compute (Railway, Cloud Run, Azure Container Apps, App Runner, Render, Fly). Vercel/Netlify only run it as functions; we warn and suggest a container target.
- The Devr app host runs web apps with the built-in backend; a custom Node or Python server needs container compute.
- MongoDB needs the Mongo variant of the starter; Postgres starters refuse Mongo with a clear message.
- Supabase Auth vs Devr sign-in: one sign-in system per app; switching is a guided migration, not silent.
- Region: database and compute in the same region (we pick the compute region by default).

## 5. Guided connection setup (per provider)

Every provider card has: what it is (one line), why you might want it, what it costs (link), and a numbered guide.

- **Connect with OAuth where the provider offers it** (GitHub App, Vercel, Netlify, Supabase, Google): one button,
  the provider's consent screen, back to Devr. On Devr Cloud we own the OAuth apps; self-hosters get a
  one-time "register the app" helper (GitHub App manifest flow already designed) or fall back to a token.
- **Token providers** (Railway, Neon, Atlas, Cloudflare): deep link to the exact token page, the exact scopes to tick,
  a paste field, Test.
- **Big clouds** (Google Cloud, Azure, AWS): we generate the exact least-privilege setup for them:
  a one-paste Cloud Shell / Azure CLI / CloudShell script that creates a service account / app registration / IAM role
  limited to what Devr needs, prints a single credential blob, and the person pastes it back.
  Devr then runs Test, which checks each permission and names any that are missing.
- **Errors in plain words**: "This token can't create projects. Create a new one with 'Full access' ticked" — never raw API errors.

## 6. Where it appears

1. **Setup wizard (self-hosted and Cloud):** step "Where your apps go", default "Pick for me (recommended)" pre-selected, "Set up later" always available.
2. **Settings → Where your apps go** (admins): Pick for me (with its two modes and a preview of what it picks with today's connections), presets, the four slot defaults, Connections list with status, Test, Replace, Remove.
3. **Publish panel (per app, owners and admins):** "Devr picked: … because …" (or the recommendation to accept in Ask mode, or "Publishing to: …"),
   with a Change link that opens Pick for me and the same four slots for this app, with compatibility checks inline and the cost line.
4. **App page:** each slot's live status, links (repo, live URL, database console), Redeploy, Roll back, Move to another provider (guided, stage 3).

## 7. Moving between providers (no lock-in)

Every app can be moved: code (push the repo elsewhere), compute (redeploy), database (dump/restore with a progress view and a
read-only window), files (copy). Stage 1 supports Devr → Railway; others follow the same job pattern.
This is a core selling point for open source: your apps are never trapped, not even in Devr Cloud.

## 8. Engineering design

- `app/lib/.server/hosting/` with four provider interfaces (CodeProvider, ComputeProvider, DatabaseProvider, FilesProvider),
  each exposing: `describe()`, `validateConfig()`, `testConnection()`, `createForApp(app, env)`, `status()`, `destroy()`;
  plus `compatibility(stack, app)`.
- Connections table (encrypted credentials, provider, label, tested_at, last_error); stacks table (workspace default,
  per-app overrides); all provisioning through the existing job queue, `once()` operations and the worker.
- Provider SDK calls through injected transports; contract tests per provider against recorded fixtures; a nightly
  live smoke test per provider on Devr Cloud test accounts.
- Secrets: never sent to the browser or the AI; per-app credentials generated by Devr where the provider allows.

## 9. The commercial model

**Open source (MIT) — Devr Community:** everything in this document, self-hosted, unlimited users and apps,
bring your own model keys and cloud connections. This must stay genuinely complete; it is what makes the project trend.

**Devr Cloud (hosted, paid):**
- Free: 1 builder, 3 apps on the Devr host, included AI credit to try it.
- Pro (per builder / month): unlimited apps, own domains, included AI usage with routing and caching, Railway/Vercel/Supabase connections with one-click OAuth.
- Team: shared workspace, roles, audit log, app invites at scale, usage limits per person, priority builds.
- Enterprise: SSO (SAML/OIDC), SCIM, audit export, data residency, private networking to company cloud, support SLA, on-prem install help.
- **Managed resources:** on Cloud, the "Simple" stack's database, files and compute are run by us and billed by usage (Stripe metered billing),
  with a hard monthly cap each workspace sets. People never need a cloud account to ship a real app.
- **AI usage:** customers can bring their own key (no markup) or use Devr credits (routing + caching make credits cheaper than raw API prices for most builds).

Licensing: MIT for the core; Cloud-only services (billing, managed resources control plane) live in a separate private service.
No feature is removed from open source to sell Cloud; Cloud sells convenience, scale and compliance.

## 10. Friction we expect, and the answer

| Moment | Friction | Answer |
|---|---|---|
| First publish | "What is hosting?" | Simple preset, no question asked |
| Connecting a cloud | Token scopes, IAM | Exact deep links, scope lists, generated least-privilege scripts, Test with named missing permissions |
| Cost surprise | Supabase/Railway charges | Cost line before creating anything; monthly cap on Cloud; free-tier aware recommendations |
| Supabase quota | Free projects run out | Detect quota, offer shared-project mode with one click |
| Broken deploy | Red logs | Plain summary + the QA agent fixes code issues automatically; config issues get a one-line fix |
| Credential expires | Silent failures | Daily connection health check, banner + email to admins before things break |
| Leaving | Lock-in fear | "Move this app" on every slot; export everything as code + SQL dump + files |
| Self-host install | Docker, env files | One-command install, then everything in the browser wizard |

## 11. Delivery order

1. Stage 1 (in progress): slots + connections model; GitHub code; Devr and Railway compute; Devr and Railway Postgres / MySQL / MongoDB databases; Devr files; Pick for me (capability catalogue, recommender, Auto and Ask modes); wizard + Settings + Publish panel; compatibility checks. Dokploy, Coolify, Render, Fly.io, Neon and Supabase are listed as coming soon (no behaviour yet).
2. Stage 2: Supabase (both isolation modes), Neon, Vercel, Netlify, Dokploy and Coolify (server URL + API token), Cloudflare R2, S3; OAuth connect buttons; cost lines. Each ships by adding its provider and flipping it on in `WORKING_PROVIDERS`; Pick for me starts using it with no other change.
3. Stage 3: Google Cloud Run + Cloud SQL + GCS, Azure Container Apps + Azure PG + Blob, AWS App Runner + RDS + S3 with generated least-privilege scripts; move-between-providers.
4. Commercial: Devr Cloud billing (Stripe metered), managed resources, plans, SSO/SCIM.

Each stage ships on its own, behind the same four slots, so nothing built earlier is thrown away.
