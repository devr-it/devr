# Launch checklist

The open-source launch of Devr: Show HN first, Product Hunt the day after. This page is the go/no-go gate, the
schedule, the demo script and the first issues for new contributors.

## Go/no-go gate

We launch only when **all** of these are true. Any "no" moves the date; it does not shrink the gate.

- [ ] **The 10-minute test.** A non-technical person (not on the team, never seen Devr) goes from the README to a
      published app they can open on their phone in **10 minutes or less, unaided**. We watch and don't help. Run it
      with at least 3 different people; every one must make it.
- [ ] **8 out of 10 dry-run installs succeed.** Ten fresh installs with the README one-liner, by ten different people,
      on a mix of machines: macOS (Apple silicon and Intel), Windows with WSL2, Ubuntu VPS (2 vCPU / 4 GB), and the
      Railway path. Success means the Studio opens and the first app publishes with no manual fix. Every failure gets
      an issue and a fix before launch, even if 8 already passed.
- [ ] **CI green on `main`:** typecheck, lint, vitest, build, app host and worker tests, the Studio smoke test, and
      the install and compose checks. The nightly golden path (`.github/workflows/nightly-e2e.yml`) green for the
      last 7 nights.
- [ ] **Tier 1 golden path verified end to end** on a clean machine: Devr app host publish, then Railway + GitHub
      own hosting (repo, database, live URL, Publish changes, roll back, archive).
- [ ] **Railway template live** and the README button points at it (replace `REPLACE_WITH_TEMPLATE_CODE`).
- [ ] **README media in place:** the screenshots in `docs/assets/` (landing light and dark, home, settings) are
      captured from a local build; still to record: a 20–30 second demo GIF (prompt → brief → build → Publish → live
      URL) for the top of the README.
- [x] **Settings → Help → Copy diagnostics** shipped (the bug template asks for it).
- [ ] **Contacts filled in:** the enforcement email in CODE_OF_CONDUCT.md; private vulnerability reporting turned on
      in the repository settings; Discussions turned on (linked from the issue template config).
- [ ] **Desktop downloads exist:** `devr-it/devr-desktop` has a release with macOS and Windows builds (the
      Studio links to it).
- [ ] **Repository settings:** description, topics, social preview image, `good first issue` and `help wanted` labels,
      the 15 issues below filed, branch protection on `main` requiring CI.
- [ ] **Security pass:** secrets never reach the browser, AI or logs; app host on its own origin; `SETUP_CODE` advice
      for public servers is in the README path.

## Sequencing

| When                         | What                                                                                                                                                                                                                      |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **T-3 weeks**                | Freeze features. Only fixes on the golden path. Start the 10 dry-run installs and the 10-minute tests; file every snag. Build the Railway template. File the good-first issues.                                           |
| **T-2 weeks**                | Fix everything the dry runs found. Ship Copy diagnostics. Record the demo GIF and screenshots. Draft the Show HN post and first comment, the Product Hunt page, and a short blog post explaining why Devr exists. |
| **T-1 week**                 | Re-run the gate from scratch on fresh machines. Tag a release. Line up 5–10 people who have used it to be around on launch day to answer questions honestly (no vote asking). Prepare a FAQ: models, cost, WebContainers license, how it differs. |
| **T-2 days**                 | Final go/no-go meeting against the gate above. Load test the demo instance. Make sure someone is on call for install issues for 48 hours.                                                                               |
| **Launch day (Tue, Wed or Thu, about 8–9am ET)** | Post **Show HN**: "Show HN: Devr – an open-source app builder your whole team can self-host". Post the first comment yourself (who it's for, what's built on what, what's experimental). Answer every comment for the first 6 hours, plainly, and say "you're right" when they are. Fix install bugs same day. |
| **Day 2**                    | **Product Hunt** at 12:01am PT, with the demo GIF and the 60-second video. Share in relevant communities where self-promotion is welcome.                                                                                 |
| **Week after**               | Triage every issue within 24 hours. Merge first contributor PRs quickly. Write up what we learned and what changes in the roadmap.                                                                                       |

## Demo script (60 seconds)

One take, real product, nothing sped up except the build itself (say so on screen).

| Time   | On screen                                                                                                   | Voice-over                                                                                     |
| ------ | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 0–5s   | Terminal: the install one-liner, then the browser opening the setup page.                                   | "This is Devr: your team's own app builder, running on our server."                       |
| 5–12s  | Setup: admin account, paste an AI key, **Test key** says it works.                                          | "One command to install. Pick any AI model and bring your own key."                           |
| 12–22s | Type: "A leave tracker for my team. People request days off, managers approve." Brief appears.             | "Describe the app in plain words. Devr writes the brief first: screens, data, who can do what." |
| 22–35s | The build in the preview (sped up, labelled "2x"). Devr runs the app and fixes an error it found.       | "Then it builds it, runs it, and fixes what's broken on its own."                             |
| 35–45s | Click **Publish**. Steps tick through to "Live at …". Open the link on a phone.                             | "Publish, and it's a real app: its own address, sign-in and database."                        |
| 45–53s | Sign in on the phone, request a day off; on the laptop, the manager approves.                               | "Real users, real data, with roles."                                                           |
| 53–60s | Logo, the GitHub URL, "MIT · self-hosted · any model".                                                      | "Devr. Open source, MIT. Link below."                                                      |

## Good first issues

Fifteen small, real gaps found in the code. Each is self-contained and has a clear "done".

1. **Add `worker/README.md`.** TEAM_MODE.md links to it but it does not exist. Cover what the worker does, its
   environment variables (`DATABASE_URL`, `TEAM_SECRET_KEY`, `DEVR_WORKER_CONCURRENCY`, Railway/GitHub keys), the
   job kinds from `app/lib/.server/infra/jobs.ts`, and how to run its tests.
2. **Remove the duplicate settings row in TEAM_MODE.md.** The `RAILWAY_API_TOKEN, RAILWAY_WORKSPACE_ID, GITHUB_TOKEN,
   RESEND_API_KEY` row appears twice in the Settings table; merge them.
3. **Update PROJECT.md.** It still says projects live only in browser storage with no shared database, that production
   runs on Cloudflare Workers via `wrangler.jsonc`, and that desktop code is in `electron/` (it is `desktop/`).
   Describe team mode in Postgres, the app host, the worker and the Docker deployment.
4. **Document the missing variables in `.env.example`.** `DEVR_GITHUB_ORG`, `DEVR_MAX_APPS`,
   `DEVR_EMAIL_FROM`, `DEVR_WORKER_CONCURRENCY` and `STUDIO_URL` are read by the code but not listed.
5. **Align Node versions and add `.nvmrc`.** `package.json` says `>=22.12.0`, the worker needs `>=22.18` (it imports
   `.ts` files), the Studio Dockerfile uses Node 22 and the worker Dockerfile Node 24. Pick one supported range and use
   it everywhere.
6. ~~**Add Settings → Help with Copy diagnostics.**~~ Done: `app/components/settings/HelpSection.tsx`.
7. **Replace `/api/system/diagnostics`.** `app/routes/api.system.diagnostics.ts` still checks GitHub/Netlify tokens and
   cookies from the old single-user setup. Make it admin-only and return the Devr health that item 6 shows.
8. **Lint the app host and worker.** `pnpm run lint` only runs on `app/`, so `apphost/*.mjs` and `worker/*.mjs` are
   never linted. Add them to the script (`eslint.config.mjs` already exempts `worker/**` from the no-relative-imports
   rule; give `apphost/**` the same) and fix what it finds.
9. **Warn about low Docker memory in `install.sh`.** The README says the first build needs about 4 GB. Read
   `docker info --format '{{.MemTotal}}'` and print a clear warning with how to raise it in Docker Desktop.
10. **Check for `curl` in `install.sh`.** The health wait loop uses `curl`; when it is missing (possible with
    `./install.sh` from a copy) the script waits three minutes and then blames the Studio. Check up front, like `git`.
11. **Say the worker starts too.** `install.sh`'s header and final message, and the README, say it starts "the Studio,
    the app host and a database", but `docker-compose.yaml` also starts the worker. Make the messages match.
12. **Test the app host's routing and backend.** `apphost/` has tests for `lib`, `rules`, `files`, `invites`,
    `connectors` and images, but none for `server.mjs` or `backend.mjs`. Add `node:test` cases for live vs test paths
    (`/<app>/` and `/_dev/<app>/`) and the `_api` error answers.
13. **One command for the service tests.** Add `pnpm run test:services` to the root `package.json` that runs
    `node --test` in `apphost/` and `worker/`, and use it in CONTRIBUTING.md and CI.
14. ~~**Start the changelog.**~~ Done: `CHANGES.md` starts at Devr 0.1.
15. ~~**Drop the older deploy connectors.**~~ Done: Vercel, Netlify, GitLab and Supabase connectors are removed; publishing goes through the Publish panel.
