# Roadmap

Devr's promise: a person who has never heard of a database publishes a real app in one click, and a team with its
own cloud can put every piece exactly where it wants. The full design is in
[docs/plans/where-apps-go.md](plans/where-apps-go.md). This page is the short version: what works today, what is
experimental, and what comes next.

## Launch priorities

These come before any new feature. The main risk to Devr is not missing providers; it is a first run that fails.

1. **The golden path never breaks.** README → install → setup → first app → Publish → live link, for a non-technical
   person, in about 10 minutes, without help. Every release is checked against it (see the
   [launch checklist](launch-checklist.md)).
2. **Depth before breadth.** Tier 1 gets the reliability work, the docs and the tests. New providers stay experimental
   until they have a contract test and a named owner.
3. **Failures explain themselves.** Plain-language errors with a next step, a **Copy diagnostics** button in Settings →
   Help, and health checks people can read.
4. **No lock-in.** Every app can leave: its own repository, its own database, export as code + SQL dump + files.
5. **Open source stays complete.** Nothing is removed from the MIT project to sell a hosted version.

## Support tiers

| Tier                        | What                                                                                                                                    | Status                                                                                                                                |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Tier 1 · golden path**    | **Devr app host** (built-in sign-in, database and files) and **Railway** (with GitHub: own repo, Railway project and Postgres per app) | Supported. Tested in CI, documented, fixed first.                                                                                     |
| **Tier 2 · experimental**   | Supabase, Neon, Vercel, Netlify, Cloudflare R2, Amazon S3; one-click OAuth connections; cost lines before creating anything             | Experimental. The older Vercel, Netlify and Supabase connectors in Settings work for some projects but are not part of the Publish flow. |
| **Tier 3 · experimental**   | Google Cloud Run + Cloud SQL + GCS, Azure Container Apps + Azure PG + Blob, AWS App Runner + RDS + S3, with generated least-privilege setup scripts | Planned. Experimental when it lands.                                                                                                  |

Experimental means: it may change or break between releases, it is off the golden path, and bugs are fixed by the
provider's owner when they can. A provider moves up a tier when it has a contract test, a named owner, docs a
non-engineer can follow, and two releases without a breaking bug.

### Provider owners

| Provider             | Tier | Owner |
| -------------------- | ---- | ----- |
| Devr app host    | 1    | core team |
| Railway              | 1    | core team |
| GitHub (code)        | 1    | core team |
| _your provider here_ | 2/3  | see [CONTRIBUTING.md → Adding a hosting provider](../CONTRIBUTING.md#adding-a-hosting-provider) |

## Now (stage 1, in progress)

- Own hosting on Railway + GitHub: repository, project, Postgres (MySQL, Mongo and Redis also supported), test and live
  environments, Publish changes, redeploy, roll back, custom domains, archive. **Shipped.**
- Built-in backend on the app host: sign-in (including Sign in with Devr), roles, records, files and app invites.
  **Shipped.**
- The four-slot model (code, runs on, database, files) with reusable, tested **Connections** and per-app overrides.
- **Where your apps go** in the setup wizard, Settings and the Publish panel, with presets (Simple is the default).
- Compatibility checks before Publish (for example: a FastAPI server needs container hosting).
- Settings → Help with **Copy diagnostics** for bug reports.
- One-click Railway template for installing Devr itself.

## Next (stage 2, experimental)

- Supabase (project per app or shared project with a schema per app), Neon (branch per environment), Vercel, Netlify,
  Cloudflare R2, S3.
- One-click OAuth connections where providers offer them; exact token pages and scopes where they don't.
- A cost line before anything is created, and free-tier aware recommendations.
- Daily connection health checks with a banner before things break.

## Later (stage 3, experimental)

- Google Cloud, Azure and AWS, with a generated one-paste least-privilege setup script and a Test that names missing
  permissions.
- **Move this app** between providers: code, compute, database (dump and restore with progress) and files.

## Not planned for the open-source project

Paid plans, metered managed resources and SSO/SCIM belong to a possible hosted offering and would live in a separate
service. They are not required to self-host Devr and nothing in this repository depends on them.

Have an opinion on the order? Open an issue or a discussion; the roadmap changes with what teams actually need.
