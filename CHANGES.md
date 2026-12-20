# Changes

## 0.1 (December 2026)

The first public release of Devr.

### Building

- A product brief from a one-line idea, then a full build without questions: plan, screens, data, sign-in and checks.
- Full-stack starters (React + Node + Postgres, FastAPI, React) with a polished UI kit, a brand colour from the brief,
  and reviewed sign-in that the AI uses instead of writing its own.
- The preview starts right after the plan and grows on screen; builds carry on by themselves until every planned step
  is built.
- An automatic tester checks every goal in the brief, reports what's missing, fixes it, and restores the app's data
  afterwards.
- Visual editor: click anything in the preview and change its text, colours, spacing or images directly.
- Model routing across Anthropic, OpenAI and OpenRouter (Auto, strong or fast), prompt caching that reuses over 90% of
  each request, spend tracking, per-build pauses and team budgets, and an optional "Faster builds" mode.

### Publishing

- A built-in backend for every published app: sign-in, roles, records, files and invites, separate for test and live.
- "Pick for me" hosting that chooses where each app runs from your connections, or your own choice of code host,
  server, database and file storage per app.
- Safe publishing: updates that would delete data are blocked with a plain explanation, and every publish is backed up
  with one-click restore.
- Optional own address per app (`<app>.apps.example.com`) so apps never share cookies.
- Apps can connect to people's own tools (Google Sheets, Slack and more) through Nango, without tokens reaching the app.

### Teams

- Accounts, invites, roles, shared projects, live presence, an app gallery with remix, share links and the
  "Made with Devr" badge.
- Command palette (⌘K), keyboard shortcuts, a welcome tour, Settings → Help with one-click diagnostics.
- Desktop app for macOS and Windows, and a one-command Docker install.
