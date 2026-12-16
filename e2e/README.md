# Golden path end to end

`golden-path.spec.ts` checks the path every new Devr team takes, against a real Studio in team mode:

| Part | Needs an AI key | What it checks | Runs |
| ---- | --------------- | -------------- | ---- |
| **Smoke** (`@smoke`, about a minute) | No | The Studio answers `/api/health`; first-run setup creates the admin (later runs sign in); Settings opens; **Settings → Help** reports the database as working and **Copy diagnostics** gives a redacted block. | Every pull request (`ci.yml`, job *Studio smoke test*) and nightly |
| **Golden path** (10–30 minutes) | `DEVR_E2E_ANTHROPIC_KEY` | Saves the key, builds "a simple to-do list for my team", waits for the preview and the app check (QA card), publishes to the built-in app host, opens the published address (HTTP 200), adds a to-do and checks it is still there after a reload. | Nightly (`nightly-e2e.yml`) and on demand |

Without the key the golden-path test is skipped with a clear message, and the smoke part still runs.

The older suite in `e2e-tests/` mocks the AI and runs in single-person mode; this one uses the real thing.

## Run the smoke part locally (no key)

You need Postgres running locally and Playwright's Chromium (`pnpm exec playwright install chromium`).

```bash
createdb devr_e2e
pnpm run build

export DATABASE_URL=postgres://localhost:5432/devr_e2e TEAM_SECRET_KEY=$(openssl rand -hex 32)
e2e/serve.sh --apphost          # Studio on :5298, app host on :8080 (APPHOST_PORT to change), logs in e2e/logs/
pnpm run test:smoke

e2e/serve.sh --stop && dropdb devr_e2e
```

The first run creates the admin `golden-path@example.com`; later runs against the same database sign in as them. Change
the account with `DEVR_E2E_ADMIN_EMAIL`, `DEVR_E2E_ADMIN_PASSWORD` and `DEVR_E2E_ADMIN_NAME`, and the
Studio address with `DEVR_E2E_BASE_URL` (default `http://localhost:5298`). With `DEVR_E2E_EXPECT_APPHOST=1`
the Help check also requires the app host to be reachable.

## Run everything locally

Same as above, then pass a key:

```bash
DEVR_E2E_ANTHROPIC_KEY=sk-ant-... pnpm run test:golden
```

A full run spends a little on the AI provider (one build, one app check). Leave Railway and GitHub keys unset so
Publish goes to the built-in app host.

## When it fails

Traces, screenshots and videos of failed tests are in `e2e/test-results/`, and the HTML report in
`e2e/playwright-report/` (`pnpm exec playwright show-report e2e/playwright-report`). The nightly job uploads both, with
the Studio and app host logs, and opens (or comments on) a GitHub issue labelled `nightly-e2e`.

Only network calls are retried (connection refused, reset, DNS). A wrong answer, a missing button or a failed app check
fails the run: on the golden path, that is exactly what we want to hear about.
