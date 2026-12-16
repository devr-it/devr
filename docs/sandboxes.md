# Devr Sandboxes

Devr Sandboxes are optional. With them, every open project runs in its own isolated container on a
server you control; without them, projects run inside each person's browser (README.md, "Previews").
The AI and the person work against the same live machine: real files, a real terminal, any stack (Node,
Python, Postgres), and a preview link.

```
Studio ───────────HTTPS──> Runner (host service) ──Docker API──> one container per project
                                 │                                   └─ sandbox agent (:7070)
person's browser ──> <project>--preview.preview.example.com ──> runner proxy ──> app port in that container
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

Docker on a Linux server you control (any provider). It can be the server Devr runs on, though a
separate one keeps the code people build away from your database. Railway cannot run containers inside a
service, so the runner is its own server:

```sh
cd sandbox
docker build -f image/Dockerfile -t devr-sandbox:latest .
docker build -f runner/Dockerfile -t devr-sandbox-runner .
sudo sh host/firewall.sh
docker run -d --name devr-runner --restart unless-stopped --network host \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -e SANDBOX_RUNNER_SECRET=... -e SANDBOX_PREVIEW_DOMAIN=preview.example.com devr-sandbox-runner
```

Put TLS in front of it: `sandbox.example.com` for the runner API and `*.preview.example.com` for previews (a wildcard DNS record and certificate). Give previews their own name, not the one published apps use. Optional runner settings: `HOST` (listen address, e.g. 127.0.0.1 behind the proxy), default and maximum per-sandbox limits, `SANDBOX_MAX_RUNNING` (beyond it a start gets 503 `at_capacity`), and `SANDBOX_RESOLV_CONF` (a resolv.conf mounted into each sandbox; needed under gVisor, whose network stack can't reach Docker's built-in resolver).

Then tell the Studio where it is, in `.env`, and restart it:

```
SANDBOX_RUNNER_URL=https://sandbox.example.com
SANDBOX_RUNNER_SECRET=<the same secret, at least 32 characters: openssl rand -hex 32>
```

Sandboxes belong to signed-in people, so they need team mode (`DATABASE_URL`). Locally: Docker Desktop, Colima or
OrbStack.

Tests: `cd sandbox && npm test` (agent and runner); `DEVR_DOCKER_TESTS=1 node --test
runner/docker.integration.test.mjs` runs the whole thing against real Docker.

## Pausing, waking and waiting in line

What counts as use, and so keeps a sandbox running (`SANDBOX_IDLE_MINUTES`, default 20):

- requests to a preview, and calls that work on the project (files, starting a command);
- an open command stream (an install, a test run), until it ends;
- traffic on a live reload socket or an app's own event stream, keepalives aside;
- `POST /sandboxes/:id/touch`, which the Studio sends every minute while the project's tab is visible.

A hidden tab does not keep a sandbox running. A build nobody watches may finish, for at most six
idle periods. The event feed, the command list and state, the port list and `touch` never start a
paused sandbox: they answer 409 `stopped` (`touch` answers `{"status": "stopped"}`). Anything else,
including opening the preview or a live reload socket, starts it.

The app's server starts again by itself: the agent remembers the last command the Studio started
with `"purpose": "run"` (in `.cache/devr/run.json` on the volume, signed with the sandbox's own key,
so a copied or imported note is ignored) and runs it when the sandbox starts. Asking for the same
command again while it runs returns the running one.

`SANDBOX_MAX_RUNNING` is a hard limit. Beyond it a start gets 503 `at_capacity` and a place in
line, kept while its owner asks again at least every 45 seconds. Before that, the runner stops the
longest unused sandbox that has been idle for `SANDBOX_EVICT_IDLE_MINUTES` (default 5; 0 turns this
off), has no open connection of any kind, and reports that no task runs in it. One from an image
too old to say is never stopped early.

When an app cannot be shown, people get a small page that says why and tries again; the app's own
requests get the same answer as JSON (`no_port`, `unreachable`, `at_capacity`, `preview_expired`, …).

Project volumes also hold the download caches (`/workspace/.cache`) and the Python environment
(`/workspace/.venv`, made by the first `pip install`), since the home folder is in memory.

### Updating

The Studio, the runner and the image may be updated in any order; each works with the previous
version of the others. Existing containers keep the image they were made from. To move them to a
new one without touching their files, remove the stopped containers; the next start makes them again:

```sh
docker ps -aq --filter label=devr.sandbox=1 --filter status=exited | xargs -r docker rm
```

## Disk and backups

Project volumes share the host's disk and have no size limit each. Two scripts in `sandbox/host/`
keep an eye on that. Neither is installed for you; both are run as root on the runner host.

`disk-alert.sh` warns from 70% used (`DISK_ALERT_PERCENT`), in the system log and, if
`DISK_ALERT_URL` is set, to an address that takes `{"text": "…"}`.

`workspaces.sh backup` saves every project to `/var/backups/devr-sandboxes/nightly/<id>/`, without
packages, caches and build output, and keeps the last 7 (`BACKUP_KEEP`). The preview database of
the starter apps (`node_modules/.pglite`) is included; a copy taken while the app writes is like
one taken after a power cut. A backup on the same disk does not survive that disk: set
`RESTIC_REPOSITORY` (and restic's password and storage settings) to send the files elsewhere too,
with `restic forget --tag devr-sandbox --keep-daily 7 --keep-weekly 4 --prune` as its own job.

`workspaces.sh prune` finds sandboxes unused for 30 days (`--days`). **It only lists them unless
given `--apply`.** Then it saves each project to `/var/backups/devr-sandboxes/archive/`, compares the
copy with the volume file by file, and only if they match removes packages and caches (they are
installed again when the project is opened). `--delete-volumes` removes the whole volume instead;
opening the project then starts from an empty folder until the copy is put back:

```sh
tar -xzpf COPY.tar.gz -C "$(docker volume inspect -f '{{.Mountpoint}}' devr-ws-ID)"   # sandbox stopped
```

A timer for the backup (the same shape works for `disk-alert.sh`, hourly):

```ini
# /etc/systemd/system/devr-workspaces-backup.service
[Service]
Type=oneshot
EnvironmentFile=-/etc/devr/backup.env
ExecStart=/opt/devr/sandbox/host/workspaces.sh backup

# /etc/systemd/system/devr-workspaces-backup.timer
[Timer]
OnCalendar=*-*-* 03:30
RandomizedDelaySec=15m
Persistent=true
[Install]
WantedBy=timers.target
```

Run `prune` by hand, dry run first. Try a restore once before relying on any of this.

## Monitoring

- Uptime check from outside, every minute: `GET https://<runner address>/health` must answer 200 with
  `{"ok":true}`. It shows that TLS, the proxy and the runner work, not that a sandbox can start.
- Once or twice a day, a start of a fixed test sandbox followed by a stop shows the rest works.
- Warn on disk use (above), on memory below about 10% free, and on `at_capacity` answers (503 from
  `/start` in the proxy's log): many of them mean the host needs more slots.
- `docker logs devr-runner` lists sandboxes it paused and failures it could not explain to anyone.

## One wildcard certificate for previews

With one certificate per preview name, every new project costs one, and certificate authorities
limit how many a domain gets each week (Let's Encrypt: 50). A single `*.preview.example.com`
certificate avoids that. Wildcards need the DNS-01 challenge, so the proxy must be able to add a
DNS record. With Caddy and Cloudflare:

1. Let Cloudflare answer for the name: move the domain's DNS there, or keep it where it is and
   point only the challenge at a zone on Cloudflare with one record,
   `_acme-challenge.preview.example.com CNAME _acme-challenge.preview.<zone on Cloudflare>`.
   Keep the preview records "DNS only" (grey cloud).
2. Make an API token limited to that zone, with Zone / Zone / Read and Zone / DNS / Edit. Give it to
   Caddy's service as `CLOUDFLARE_API_TOKEN` (a root-only environment file), not in the Caddyfile.
3. Use a Caddy with the DNS module (`caddy add-package github.com/caddy-dns/cloudflare`, or a build
   made with `xcaddy`); the standard package does not have it, and a package upgrade replaces it.
4. Replace the previews' site, keeping its other rules:

```caddyfile
*.preview.example.com {
	tls {
		dns cloudflare {env.CLOUDFLARE_API_TOKEN}
		# Only with the CNAME from step 1:
		# dns_challenge_override_domain _acme-challenge.preview.<zone on Cloudflare>
	}

	reverse_proxy 127.0.0.1:7171 {
		flush_interval -1
	}
}
```

5. `caddy validate`, then reload. Once a browser shows the wildcard on a
   preview name, the on-demand setting for previews (and what it asks before issuing) can go.
