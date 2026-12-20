#!/bin/sh
# Starts the built Studio in team mode (and, with --apphost, the built-in app
# host) in the background for the e2e suite, then waits until they answer.
#
#   DATABASE_URL=postgres://... TEAM_SECRET_KEY=... e2e/serve.sh [--apphost]
#   e2e/serve.sh --stop        stops only what this script started
#
# Needs `pnpm run build` first. Logs go to e2e/logs/, process ids to e2e/logs/*.pid.
# Ports: STUDIO_PORT (default 5298) and APPHOST_PORT (default 8080).

set -eu

cd "$(dirname "$0")/.."

LOGS=e2e/logs
STUDIO_PORT="${STUDIO_PORT:-5298}"
APPHOST_PORT="${APPHOST_PORT:-8080}"
WITH_APPHOST=0

stop() {
  for name in studio apphost; do
    if [ -f "$LOGS/$name.pid" ]; then
      kill "$(cat "$LOGS/$name.pid")" 2>/dev/null || true
      rm -f "$LOGS/$name.pid"
      echo "Stopped the $name."
    fi
  done
}

wait_for() {
  name="$1"
  url="$2"
  tries=0
  until curl -fsS "$url" >/dev/null 2>&1; do
    tries=$((tries + 1))
    if [ "$tries" -gt 120 ]; then
      echo "The $name did not answer $url within 2 minutes. Last log lines:" >&2
      tail -n 40 "$LOGS/$name.log" >&2 || true
      exit 1
    fi
    sleep 1
  done
  echo "The $name answers at $url."
}

for arg in "$@"; do
  case "$arg" in
    --stop)
      stop
      exit 0
      ;;
    --apphost) WITH_APPHOST=1 ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

: "${DATABASE_URL:?Set DATABASE_URL to a throwaway Postgres database}"
: "${TEAM_SECRET_KEY:?Set TEAM_SECRET_KEY (openssl rand -hex 32)}"

[ -d build/client ] || {
  echo "No build found. Run pnpm run build first." >&2
  exit 1
}

mkdir -p "$LOGS"

# The Studio first: it creates the tables the app host reads.
APP_HOST_URL="${APP_HOST_URL:-http://localhost:$APPHOST_PORT}" \
  CLOUDFLARE_INCLUDE_PROCESS_ENV=true \
  nohup node node_modules/vite/bin/vite.js preview --port "$STUDIO_PORT" --strictPort >"$LOGS/studio.log" 2>&1 &
echo $! >"$LOGS/studio.pid"
wait_for studio "http://localhost:$STUDIO_PORT/api/health"

# One page load runs the Studio's first-start table setup before the app host connects.
curl -fsS "http://localhost:$STUDIO_PORT/login" >/dev/null 2>&1 || true

if [ "$WITH_APPHOST" = 1 ]; then
  (cd apphost && npm install --no-audit --no-fund --silent)
  (
    cd apphost
    STUDIO_URL="http://localhost:$STUDIO_PORT" PORT="$APPHOST_PORT" nohup node server.mjs >"../$LOGS/apphost.log" 2>&1 &
    echo $! >"../$LOGS/apphost.pid"
  )
  wait_for apphost "http://localhost:$APPHOST_PORT/healthz"
fi
