## What changes for people using Devr

<!-- One or two sentences, in plain words. Link the issue: "Fixes #123". -->

## How I tested it

<!-- What you ran or clicked. Screenshots or a short recording for anything visible. -->

## Checklist

- [ ] `pnpm run typecheck`, `pnpm run lint`, `pnpm exec vitest run` and `pnpm run build` pass
- [ ] `node --test` passes in `apphost/` and `worker/` (if I touched them or `app/lib/.server/infra/`)
- [ ] New behavior has tests; provider code is tested against fakes, never real APIs
- [ ] No keys or tokens can reach the browser, the AI, logs or error messages
- [ ] Interface text is short and plain; docs (README, TEAM_MODE.md) updated if setup or settings changed
- [ ] New hosting provider: contract test and a named owner in docs/ROADMAP.md (see CONTRIBUTING.md)
