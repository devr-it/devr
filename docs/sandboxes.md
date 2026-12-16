# Devr Sandboxes

Every open project runs in its own isolated container on servers we control. The AI and the
person work against the same live machine: real files, a real terminal, any stack (Node,
Python, Postgres), and a preview link.

```
Studio (devr.it) ──HTTPS──> Runner (host service) ──Docker API──> one container per project
                                 │                                   └─ sandbox agent (:7070)
person's browser ──> <project>--preview.preview.devr.it ──> runner proxy ──> app port in that container
```

## Pieces

**Sandbox agent** (`sandbox/agent/`): a small Node server inside each container, no
dependencies. Everything the builder needs, over HTTP + server-sent events:

| Call                                          | What it does                                           |
| --------------------------------------------- | ------------------------------------------------------ |
| `GET /health`                                 | alive, version                                         |
| `GET /files?dir=`                             | file list (skips `node_modules`, `.git`, build output) |
| `GET /file?path=`                             | read (UTF-8, or base64 for binary)                     |
| `PUT /file`                                   | write (creates folders, atomic)                        |
| `POST /edit`                                  | exact replacements; each `old` must occur exactly once |
| `DELETE /file?path=`, `POST /move`            | remove, rename                                         |
| `POST /search`                                | text or regex search across the project                |
| `POST /exec`, `GET /exec`                     | run a command (`sh -lc`) and get its id; list commands |
| `GET /exec/:id`                               | one command's state and exit code                      |
| `GET /exec/:id/stream`                        | live output and exit code (SSE)                        |
| `POST /exec/:id/input`, `POST /exec/:id/kill` | stdin, stop (whole process group)                      |
| `GET /ports`                                  | ports the app listens on                               |
| `GET /events`                                 | file changes, process exits, ports opening (SSE)       |

Every call needs the sandbox's own token (`Authorization: Bearer`), derived from the runner
secret and the project id, so it is never stored; commands started in the sandbox never see it.
Paths are confined to `/workspace`; anything resolving outside it (including through symlinks)
is refused.

**Image** (`sandbox/image/`): Node 22, Python 3 (pip, venv), git, curl; the agent runs as the
non-root user `devr` under `tini`.

**Runner** (`sandbox/runner/`): creates, wakes and stops containers through the Docker Engine
API, and passes Studio calls and preview traffic through. Per container:

- read-only root file system; writable `/workspace` volume, `/tmp` and home in memory
- non-root user, all capabilities dropped, `no-new-privileges`, Docker's default seccomp
- memory (no swap), CPU and process-count limits, clamped to a maximum
- its own network (bridge `devr<hash>`): internet access for package installs; no route to
  other sandboxes (tested); no route to the host, private networks or cloud metadata once
  `sandbox/host/firewall.sh` is applied on the host
- gVisor (`runsc`) as the runtime when the host has it (picked up automatically)
- stopped after 20 idle minutes; the volume keeps the files; removed with the project

Runner API (`Authorization: Bearer <SANDBOX_RUNNER_SECRET>`):

| Call                               | What it does                                         |
| ---------------------------------- | ---------------------------------------------------- |
| `POST /sandboxes/:id/start`        | create or wake (optional `memoryMb`, `cpus`, `pids`) |
| `GET /sandboxes/:id`               | `running`, `stopped` or `absent`                     |
| `POST /sandboxes/:id/stop`         | stop; files kept                                     |
| `DELETE /sandboxes/:id`            | remove the container, network and files              |
| `POST /sandboxes/:id/preview-link` | a 12-hour link that opens the preview in a browser   |
| `ANY /sandboxes/:id/agent/...`     | the agent calls above (wakes the sandbox if needed)  |

Previews: `<id>--preview.<SANDBOX_PREVIEW_DOMAIN>` (the app's first port) or
`<id>--<port>--preview.<domain>`. A preview opens only through a link from the runner, which
sets a cookie valid for that one project; the cookie is removed before requests reach the
app. Live reload (WebSockets) passes through.

**Studio** (`app/lib/.server/sandbox/`): holds the runner secret on the server and calls the
runner for each project; browsers never get the secret or an agent token.

Not yet: disk quotas per sandbox (needs an XFS-backed Docker data root with project quotas).

## Where it runs

Docker on a Linux server we control (any provider). Railway cannot run containers inside a
service, so the runner is its own server:

```sh
cd sandbox
docker build -f image/Dockerfile -t devr-sandbox:latest .
docker build -f runner/Dockerfile -t devr-sandbox-runner .
sudo sh host/firewall.sh
docker run -d --name devr-runner --restart unless-stopped --network host \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -e SANDBOX_RUNNER_SECRET=... -e SANDBOX_PREVIEW_DOMAIN=preview.devr.it devr-sandbox-runner
```

Put TLS in front of it: `sandbox.devr.it` for the runner API and `*.preview.devr.it` for previews (published apps use `*.dev.devr.it` on the app host, so previews get their own name). Optional runner settings: `HOST` (listen address, e.g. 127.0.0.1 behind the proxy), default and maximum per-sandbox limits, `SANDBOX_MAX_RUNNING` (beyond it a start gets 503 `at_capacity`), and `SANDBOX_RESOLV_CONF` (a resolv.conf mounted into each sandbox; needed under gVisor, whose network stack can't reach Docker's built-in resolver). `SANDBOX_RUNNER_URL` and
`SANDBOX_RUNNER_SECRET` tell the Studio where it is. Locally: Docker Desktop, Colima or
OrbStack.

Tests: `cd sandbox && npm test` (agent and runner); `DEVR_DOCKER_TESTS=1 node --test
runner/docker.integration.test.mjs` runs the whole thing against real Docker.
