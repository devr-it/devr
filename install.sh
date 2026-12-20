#!/bin/sh
# Devr: install and start on your own server with Docker.
#
#   curl -fsSL https://raw.githubusercontent.com/devr-it/devr/main/install.sh | sh
#
# or, from a copy of the source:  ./install.sh
#
# Check only (changes nothing, starts nothing): ./install.sh --check
#   or: curl -fsSL .../install.sh | sh -s -- --check
#
# What it does: checks Docker, downloads Devr (unless you are already in a
# copy), creates .env with random secrets (only the first time; it never
# overwrites them), builds and starts the Studio, the app host and a database,
# then prints the address. Everything else is set up in your browser.
#
# Optional settings (environment variables):
#   DEVR_DIR       where to download Devr          (default: ./devr)
#   DEVR_URL       the Studio's public address          (default: http://localhost:5173),
#                      e.g. https://devr.example.com behind HTTPS
#   DEVR_APPS_URL  the address published apps are at    (default: http://localhost:8080)
#   DEVR_APPS_DOMAIN  give each app its own address, <app>.<this domain>
#                      (needs wildcard DNS and certificate; default: none, which
#                      puts all apps on one shared origin: only for trusted apps)
#   STUDIO_PORT        port for the Studio                  (default: 5173)
#   APPHOST_PORT       port for published apps              (default: 8080)
#   DEVR_CONNECTIONS=1  same as --with-connections
#   DEVR_HTTPS=1        same as --with-https
#
# Options:
#   --with-https        also run Caddy on ports 80 and 443, which gets HTTPS certificates
#                       for DEVR_URL and DEVR_APPS_URL by itself. Both must be https://
#                       addresses whose DNS already points at this server.
#   --with-connections  also run Nango, so the apps you build can connect to
#                       people's own tools (Google Sheets, Slack, ...). Nango is a
#                       separate open-source service (Elastic-licensed core) that
#                       keeps every token. Piped install: ... | sh -s -- --with-connections

set -eu

CHECK_ONLY=0
WITH_CONNECTIONS="${DEVR_CONNECTIONS:-}"
WITH_HTTPS="${DEVR_HTTPS:-}"
for arg in "$@"; do
  case "$arg" in
    --check | --dry-run) CHECK_ONLY=1 ;;
    --with-connections) WITH_CONNECTIONS=1 ;;
    --with-https) WITH_HTTPS=1 ;;
    -h | --help)
      sed -n '2,/^set -eu$/p' "$0" 2>/dev/null | sed -n 's/^# \{0,1\}//p'
      exit 0
      ;;
    *)
      printf 'Unknown option: %s (use --check to only check prerequisites, --with-connections to add Nango, --with-https to add HTTPS)\n' "$arg" >&2
      exit 2
      ;;
  esac
done

REPO_URL="${DEVR_REPO:-https://github.com/devr-it/devr.git}"
DIR="${DEVR_DIR:-devr}"
STUDIO_PORT="${STUDIO_PORT:-5173}"
APPHOST_PORT="${APPHOST_PORT:-8080}"

say() { printf '%s\n' "$*"; }
step() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() {
  printf '\n\033[31mDevr could not be installed:\033[0m %s\n' "$*" >&2
  exit 1
}

random_base64() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 32
  else
    head -c 32 /dev/urandom | base64 | tr -d '\n'
  fi
}

random_secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
  fi
}

# The last value of a setting in .env (empty when it isn't there).
env_value() { sed -n "s/^$1=//p" .env | tail -n 1; }

# The name in an address, without port: https://devr.example.com:8443/ gives devr.example.com.
host_of() { printf '%s' "$1" | sed -E 's#^[A-Za-z]+://##; s#[/?].*$##; s#:[0-9]+$##'; }

# True for a domain name: not localhost and not an IP address (those always work).
is_domain() {
  case "$1" in
    '' | localhost | *.localhost | \[*) return 1 ;;
    *[!0-9.]*) return 0 ;;
    *) return 1 ;;
  esac
}

# Turns on an optional part of docker-compose.yaml, keeping the ones already on.
add_profile() {
  current="$(env_value COMPOSE_PROFILES)"
  case ",$current," in
    *",$1,"*) return 0 ;;
  esac
  printf '\nCOMPOSE_PROFILES=%s\n' "${current:+$current,}$1" >>.env
}

# ---- 1. Docker -------------------------------------------------------------

step "Checking Docker"
command -v docker >/dev/null 2>&1 ||
  fail "Docker is not installed. Install Docker Desktop (Mac, Windows) or Docker Engine (Linux) from https://docs.docker.com/get-docker/ and run this again."
docker info >/dev/null 2>&1 ||
  fail "Docker is installed but not running (or you need sudo). Start Docker and run this again."
docker compose version >/dev/null 2>&1 ||
  fail "Docker Compose is missing. Update Docker to a version that includes 'docker compose' and run this again."
command -v curl >/dev/null 2>&1 ||
  fail "curl is needed to tell when Devr has started. Install curl and run this again."
say "Docker is ready."

# The first build needs about 4 GB. Warn only: swap can make up for less.
LOW_MEMORY=
docker_memory_mb="$(docker info --format '{{.MemTotal}}' 2>/dev/null | awk '$1 > 0 { printf "%d", $1 / 1048576 }')"
if [ -n "$docker_memory_mb" ] && [ "$docker_memory_mb" -lt 3500 ]; then
  LOW_MEMORY=1
  say ""
  say "Warning: Docker has only $docker_memory_mb MB of memory, and building Devr needs about 4 GB."
  say "If the build stops, give Docker more memory and run this again:"
  say "  Docker Desktop: Settings, Resources, Memory limit"
  say "  Colima:         colima stop && colima start --memory 6"
  say "  Linux server:   use a server with 4 GB of memory, or add swap"
fi

# ---- Check only: validate what install would use, then stop ---------------

if [ "$CHECK_ONLY" = 1 ]; then
  step "Checking only (nothing is downloaded, created or started)"
  if [ -f docker-compose.yaml ] && [ -f apphost/server.mjs ]; then
    COMPOSE_DIR=.
  elif [ -f "$DIR/docker-compose.yaml" ]; then
    COMPOSE_DIR="$DIR"
  else
    COMPOSE_DIR=
    command -v git >/dev/null 2>&1 || fail "git is needed to download Devr. Install git and run this again."
    say "Would download $REPO_URL into $DIR."
  fi

  if [ -n "$COMPOSE_DIR" ]; then
    # No .env yet: validate with placeholder secrets in a temporary folder; nothing is written here.
    if [ -f "$COMPOSE_DIR/.env" ]; then
      (cd "$COMPOSE_DIR" && docker compose config --quiet) ||
        fail "docker-compose.yaml or .env is not valid. The messages above say why."
    else
      CHECK_ENV_DIR="$(mktemp -d)"
      printf 'POSTGRES_PASSWORD=check\nTEAM_SECRET_KEY=check\n' >"$CHECK_ENV_DIR/.env"
      COMPOSE_FILE_PATH="$(cd "$COMPOSE_DIR" && pwd)/docker-compose.yaml"
      if docker compose -f "$COMPOSE_FILE_PATH" --project-directory "$CHECK_ENV_DIR" config --quiet; then
        rm -rf "$CHECK_ENV_DIR"
      else
        rm -rf "$CHECK_ENV_DIR"
        fail "docker-compose.yaml is not valid. The messages above say why."
      fi
    fi
    say "docker-compose.yaml is valid."
  fi

  for port in "$STUDIO_PORT" "$APPHOST_PORT"; do
    case "$port" in
      '' | *[!0-9]*) fail "Port '$port' is not a number. Set STUDIO_PORT and APPHOST_PORT to numbers." ;;
    esac
  done

  say ""
  say "Everything Devr needs is in place. Run ./install.sh without --check to install."
  exit 0
fi

# ---- 2. Source -------------------------------------------------------------

if [ -f docker-compose.yaml ] && [ -f apphost/server.mjs ]; then
  say "Using the Devr copy in $(pwd)."
elif [ -f "$DIR/docker-compose.yaml" ]; then
  cd "$DIR"
  say "Using the Devr copy in $(pwd)."
else
  step "Downloading Devr"
  command -v git >/dev/null 2>&1 || fail "git is needed to download Devr. Install git and run this again."
  git clone --depth 1 "$REPO_URL" "$DIR" || fail "Could not download $REPO_URL."
  cd "$DIR"
fi

# ---- 3. Settings -----------------------------------------------------------

step "Preparing settings"
NEW_SETUP_CODE=
if [ ! -f .env ]; then
  umask 077
  STUDIO_URL="${DEVR_URL:-http://localhost:$STUDIO_PORT}"
  NEW_SETUP_CODE="$(random_secret | cut -c1-12)"
  STUDIO_HOST="$(host_of "$STUDIO_URL")"
  ALLOWED_HOSTS=
  PUBLIC_HOST=
  if is_domain "$STUDIO_HOST"; then
    ALLOWED_HOSTS="$STUDIO_HOST"
    # Links and sign-in callbacks on PUBLIC_HOST are https, so it is only set for an https address.
    case "$STUDIO_URL" in
      https://*) PUBLIC_HOST="$(printf '%s' "$STUDIO_URL" | sed -E 's#^https://##; s#[/?].*$##')" ;;
    esac
  fi
  cat >.env <<EOF
# Devr settings, created by install.sh. Keep this file private and keep a copy:
# TEAM_SECRET_KEY locks away the keys you save in the browser; if it is lost,
# those keys have to be entered again.
POSTGRES_PASSWORD=$(random_secret)
TEAM_SECRET_KEY=$(random_secret)

STUDIO_PORT=$STUDIO_PORT
APPHOST_PORT=$APPHOST_PORT
STUDIO_URL=$STUDIO_URL
APP_HOST_URL=${DEVR_APPS_URL:-http://localhost:$APPHOST_PORT}

# Give each published app its own address: <app>.<domain> and <app>--dev.<domain>, e.g.
# APP_HOST_DOMAIN=apps.example.com (wildcard DNS *.apps.example.com and a wildcard certificate;
# see TEAM_MODE.md, "Give each app its own address"). Empty: all apps share one origin,
# which is only for apps from people you trust.
APP_HOST_DOMAIN=${DEVR_APPS_DOMAIN:-}

# The code the first admin account asks for, so nobody else can claim this server before you do.
SETUP_CODE=$NEW_SETUP_CODE

# Using a domain name? List it so the Studio accepts it, e.g. ALLOWED_HOSTS=devr.example.com
ALLOWED_HOSTS=$ALLOWED_HOSTS
# The one https address people use, for links in emails and sign-in callbacks, e.g. devr.example.com
PUBLIC_HOST=$PUBLIC_HOST

# AI and service keys are added in the browser during setup. Set them here only if
# you prefer; a value here always wins. See .env.example for every option.
EOF
  say "Created .env with new random secrets."
else
  # Never replace existing secrets: that would lock away saved keys and the database.
  grep -q '^POSTGRES_PASSWORD=.' .env || printf '\nPOSTGRES_PASSWORD=%s\n' "$(random_secret)" >>.env
  grep -q '^TEAM_SECRET_KEY=.' .env || printf '\nTEAM_SECRET_KEY=%s\n' "$(random_secret)" >>.env
  say "Keeping your existing .env."

  STUDIO_HOST="$(host_of "$(env_value STUDIO_URL)")"
  if is_domain "$STUDIO_HOST" && [ -z "$(env_value ALLOWED_HOSTS)" ] && [ -z "$(env_value PUBLIC_HOST)" ]; then
    say "Note: STUDIO_URL uses $STUDIO_HOST. If the Studio refuses that name, add ALLOWED_HOSTS=$STUDIO_HOST to .env."
  fi
fi

if [ -n "$WITH_HTTPS" ]; then
  for name in STUDIO_URL APP_HOST_URL; do
    case "$(env_value "$name")" in
      https://*) ;;
      *) fail "--with-https needs an https:// address in $name. Set it in .env (or, the first time, DEVR_URL and DEVR_APPS_URL) and run this again." ;;
    esac
  done
  add_profile https
  say "HTTPS is on: Caddy gets the certificates."
fi

# Connections (Nango): added once, never replaced (the encryption key locks people's tokens).
if [ -n "$WITH_CONNECTIONS" ] && ! grep -q '^NANGO_ENCRYPTION_KEY=.' .env; then
  host="$(sed -n 's/^APP_HOST_URL=//p' .env | tail -n 1 | sed -E 's#^(https?://[^:/]+).*#\1#')"
  host="${host:-http://localhost}"
  cat >>.env <<EOF

# Connections to people's own tools, through Nango (docker compose profile "nango").
# Keep NANGO_ENCRYPTION_KEY: it locks people's tokens; changing it loses every connection.
NANGO_ENCRYPTION_KEY=$(random_base64)
NANGO_DB_PASSWORD=$(random_secret)
NANGO_DASHBOARD_USERNAME=admin
NANGO_DASHBOARD_PASSWORD=$(random_secret | cut -c1-24)
# Where Devr reaches Nango (inside Docker), and where people's browsers do.
NANGO_SERVER_URL=http://nango-server:3003
NANGO_PUBLIC_URL=$host:3003
NANGO_CONNECT_URL=$host:3009
EOF
  add_profile nango
  say "Added Nango (connections) to .env."
fi

# The ports actually configured (an existing .env may use others).
STUDIO_PORT="$(env_value STUDIO_PORT)"
STUDIO_PORT="${STUDIO_PORT:-5173}"
URL="$(env_value STUDIO_URL)"
URL="${URL:-http://localhost:$STUDIO_PORT}"

# ---- 4. Start --------------------------------------------------------------

step "Building and starting Devr (the first time takes a few minutes)"
if ! docker compose up -d --build; then
  if [ -n "$LOW_MEMORY" ]; then
    fail "Docker could not start Devr, most likely because it has only $docker_memory_mb MB of memory. Give it about 4 GB or more (see the warning at the top) and run this again. Your settings are kept."
  fi
  fail "Docker could not start Devr. The messages above say why."
fi

printf 'Waiting for the Studio to answer'
tries=0
until curl -fsS "http://localhost:$STUDIO_PORT/api/health" >/dev/null 2>&1; do
  tries=$((tries + 1))
  if [ "$tries" -gt 90 ]; then
    printf '\n'
    say "The Studio is taking longer than usual. Check progress with: docker compose logs -f studio"
    break
  fi
  printf '.'
  sleep 2
done
printf '\n'

step "Devr is running"
say ""
say "  $URL"
say ""
say "Open it to finish setup in your browser: create your admin account,"
say "add an AI key, and you are ready to build."
say ""
if [ -n "$NEW_SETUP_CODE" ]; then
  say "Setup code: $NEW_SETUP_CODE"
  say "Setup asks for it once, to create the admin account. It is also SETUP_CODE in .env."
  say ""
fi
case "$URL" in
  http://localhost* | http://127.* | https://*) ;;
  *)
    say "This address has no HTTPS yet. Previews in the browser need it: see README.md,"
    say "\"Put it on a domain (HTTPS)\"."
    say ""
    ;;
esac
if grep -q '^COMPOSE_PROFILES=.*nango' .env; then
  NANGO_PUBLIC="$(sed -n 's/^NANGO_PUBLIC_URL=//p' .env | tail -n 1)"
  say "Connections: open Nango at $NANGO_PUBLIC (username and password: NANGO_DASHBOARD_* in .env),"
  say "copy the secret key from Environment settings and paste it in Devr under"
  say "Workspace keys, Connections. Then add the tools your apps may connect to in Nango."
  say ""
fi
say "Stop: docker compose stop   Start again: docker compose up -d   Logs: docker compose logs -f"
