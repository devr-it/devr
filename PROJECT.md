# How Devr is put together

This page is a map of the code for people working on Devr. For setup and scripts read the [README](README.md); for
accounts, keys and security in a shared workspace read [TEAM_MODE.md](TEAM_MODE.md).

## The pieces

```mermaid
flowchart LR
    person(["Someone building an app"]) --> studio["Studio<br/>app/ (React Router)"]
    studio -- "runs the project being built" --> runtime["Project runtime<br/>in-browser container or Devr Sandbox"]
    studio -- "model calls, tools" --> models["AI providers and connectors"]
    studio -- "projects, chats, jobs" --> db[("Postgres<br/>team mode")]
    worker["Worker<br/>worker/"] -- "picks up jobs" --> db
    visitors(["People using a published app"]) --> apphost["App host<br/>apphost/"]
    apphost --> db
```

| Folder     | What lives there                                                                                    |
| ---------- | --------------------------------------------------------------------------------------------------- |
| `app/`     | The Studio: screens in `app/components/`, routes in `app/routes/` (listed in `app/routes.ts`).      |
| `workers/` | The server entry (`workers/app.ts`) that hands each request, with its environment, to React Router. |
| `worker/`  | Background jobs: provisioning, publishing, redeploys, roll-backs, domains.                          |
| `apphost/` | Serves published apps and the backend built into each one.                                          |
| `sandbox/` | Devr Sandboxes: the agent inside each project container and the runner that manages them.           |
| `desktop/` | The desktop app for macOS and Windows.                                                              |

## A chat turn

The chat screen sends the conversation to `app/routes/api.chat.ts`. That route checks the request, picks the model
(the provider catalogue is `app/lib/models/catalog.ts`), gathers the files that matter, lets the model call project
tools and connected services (MCP connections go through `app/lib/services/mcpService.ts`), and streams the answer
back. Server-only code sits under `app/lib/.server/`.

## Where a project runs

Without a sandbox runner, the project being built runs inside the browser tab: `app/lib/webcontainer/` starts the
in-page container that holds its files, terminals, dev server and preview. With a runner configured, each project gets
its own Devr Sandbox container instead. Either way this is separate from the server that serves the Studio.

## Where things are saved

With `DATABASE_URL` set, Devr is in team mode: projects, chats and settings are stored in Postgres and shared by
everyone in the workspace. Without it, Devr is for one person and keeps chats and snapshots in the browser's IndexedDB
(`app/lib/persistence/`), with smaller preferences in `localStorage` and cookies.

## Building and running

Vite builds the Studio with React Router. `docker-compose.yaml` (started by `install.sh`) runs the Studio, the app host
and Postgres on one machine; `wrangler.jsonc` configures the Cloudflare Workers build.
