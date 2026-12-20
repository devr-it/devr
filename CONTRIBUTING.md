# Contributing to Devr

Thanks for helping. Devr is built for people who don't write code, so the bar for every change is: does it make the
path from "describe an app" to "it's live" shorter, clearer or more reliable for them?

Good places to start: issues labelled `good first issue`, ideas in
[Discussions](https://github.com/devr-it/devr/discussions), and docs that are out of date.
For anything larger than a small fix, open an issue first so we can agree on the approach before you spend the time.

## Dev setup (about 10 minutes)

You need Node 22.18 or later (24 recommended; the worker tests import TypeScript directly, which needs 22.18+),
[pnpm](https://pnpm.io/installation) (the version is pinned in `package.json`, `corepack enable` picks it up) and
PostgreSQL 15 or later running locally (or `docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=dev postgres:17-alpine`).

```bash
git clone https://github.com/devr-it/devr.git
cd devr
pnpm install

cp .env.example .env.local
# In .env.local set:
#   DATABASE_URL=postgres://localhost:5432/devr
#   TEAM_SECRET_KEY=<output of: openssl rand -hex 32>
createdb devr

pnpm run dev
```

Open the address it prints. On a fresh database you land on `/setup`: create an admin, paste an AI key, skip the
optional connections. Tables are created on first start.

To run the other services from source (both need the same `DATABASE_URL` and `TEAM_SECRET_KEY`):

```bash
cd apphost && npm install && STUDIO_URL=http://localhost:5173 node server.mjs   # published apps on :8080
cd worker && npm install && node main.mjs                                       # background jobs
```

The desktop app is a separate package; see [desktop/README.md](desktop/README.md).

## Checks

Run these before opening a pull request. CI runs the same ones ([.github/workflows/ci.yml](.github/workflows/ci.yml)).

```bash
pnpm run typecheck            # tsc
pnpm run lint                 # eslint (pnpm run lint:fix fixes the easy ones)
pnpm exec vitest run          # unit and integration tests
pnpm run build                # production build

(cd apphost && npm install && node --test)
(cd worker && npm install && node --test)
```

CI also runs a fast browser smoke test against a real Studio in team mode (setup, Settings, Settings → Help), checks
`install.sh --check` with ShellCheck and validates `docker-compose.yaml`. To run the smoke test yourself, see
[e2e/README.md](e2e/README.md): `e2e/serve.sh --apphost` then `pnpm run test:smoke` (no AI key needed). Every night,
[nightly-e2e.yml](.github/workflows/nightly-e2e.yml) builds, checks, publishes and uses a real app with a real AI model,
and opens an issue labelled `nightly-e2e` when that breaks.

The worker's Postgres queue tests are skipped unless you point them at a throwaway database:
`TEST_DATABASE_URL=postgres://localhost/devr_worker_test node --test` (its Devr tables are emptied).

A pre-commit hook (husky) runs typecheck and lint. Tests never call real provider APIs: HTTP clients take an injected
transport, and tests use fakes (see `app/lib/.server/infra/fakes.test-helper.ts`).

Vitest runs tests in `node` by default. If a test needs a DOM, add it to `DOM_TESTS` in `vitest.config.ts`.

## Commits and pull requests

- **Commit messages:** one plain sentence in the imperative, saying what changed for the person using Devr, for
  example `Invite people to published apps by email` or `Keep the desktop app out of Studio checks`. No prefixes
  (`feat:`), no emoji. Add a body when the why isn't obvious.
- **One change per pull request.** Small pull requests get reviewed quickly.
- **Words in the interface:** short, plain English, no jargon. Say what happened and what to do next.
- **Secrets:** provider keys and tokens never reach the browser or the AI, and never appear in logs or errors. Use
  `safeMessage()` from `app/lib/.server/infra/errors.ts` for anything shown to people.
- **Screenshots** for any visible change, and a note on how you tested it.

## Adding a hosting provider

Hosting providers (where published apps, their code, database and files go) live in `app/lib/.server/infra/`. The
Railway (`railway.ts`) and GitHub (`github.ts`) clients are the reference implementations, and
[docs/plans/where-apps-go.md](docs/plans/where-apps-go.md) describes the direction (four slots: code, runs on,
database, files). Before writing code, open an issue with the provider, the slot it fills and who will maintain it.

A new provider is accepted when it has:

1. **A client with an injected transport.** Take an `HttpTransport`, `Sleep` and `InfraLogger` (from `http.ts`) in the
   constructor, read responses with the size-capped `readJson`/`readText`, and map provider failures to `InfraError`
   codes with plain-language messages. Never put tokens in error text.
2. **Idempotent steps.** Every create call runs inside `once()` (`operations.ts`) and marks what it creates with the
   ownership marker (`markerFor`), so a retried job never makes a second project, repository or database.
3. **A contract test.** A `<provider>.spec.ts` next to the client, running against a fake of the provider's API in
   `fakes.test-helper.ts` (or recorded fixtures), that covers: create, read status, a retry after a partial failure, an
   auth error, a rate limit, and destroy. Follow `railway.spec.ts`.
4. **Jobs wired through the worker.** Provisioning and changes go through the job queue (`jobs.ts`, `provision.ts`), not
   request handlers, so they survive restarts.
5. **Setup that a non-engineer can follow.** Where to get the key, which scopes to tick, a **Test** button with a plain
   result, and a line in [TEAM_MODE.md](TEAM_MODE.md).
6. **A named owner.** Add yourself (GitHub handle) to the "Provider owners" table below. The
   owner answers issues for that provider. New providers start as **experimental**; a provider with no owner
   for two releases is hidden behind the experimental flag again.

### Provider owners

| Provider        | Support      | Owner     |
| --------------- | ------------ | --------- |
| Devr app host   | Supported    | core team |
| Railway         | Supported    | core team |
| GitHub (code)   | Supported    | core team |

## Reporting bugs and asking for features

Use the [issue templates](https://github.com/devr-it/devr/issues/new/choose). For bugs, press **Copy diagnostics** in
**Settings → Help** and paste the result into the report. Security problems go through [SECURITY.md](SECURITY.md), never a
public issue.

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).

Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
