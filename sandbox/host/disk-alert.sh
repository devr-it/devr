#!/bin/bash
# Warns when the disk that holds the sandboxes is filling up. Run it from a timer (see
# docs/sandboxes.md, "Disk and backups"). Changes nothing.
#   DISK_ALERT_PERCENT  warn from this much used (default 70)
#   DISK_ALERT_URL  optional: an https address that takes {"text": "..."} (Slack and others)
# Exits 1 when it warned, so the timer's unit shows as failed too.
set -euo pipefail

limit="${DISK_ALERT_PERCENT:-70}"
[[ "$limit" =~ ^[0-9]+$ ]] || { echo "DISK_ALERT_PERCENT must be a number." >&2; exit 2; }

data="${DOCKER_DATA_ROOT:-$(docker info --format '{{.DockerRootDir}}')}"
used="$(df -P "$data" | awk 'NR == 2 { sub("%", "", $5); print $5 }')"
inodes="$(df -Pi "$data" | awk 'NR == 2 { sub("%", "", $5); print $5 }')"
[[ "$inodes" =~ ^[0-9]+$ ]] || inodes=0

if (( used < limit && inodes < limit )); then
  echo "Disk is fine: ${used}% used, ${inodes}% of inodes."
  exit 0
fi

text="Devr sandboxes on $(hostname): disk ${used}% used, inodes ${inodes}% (warning from ${limit}%). Biggest first: docker system df -v. To free space: workspaces.sh prune."
echo "$text" >&2
command -v logger >/dev/null 2>&1 && logger -p user.warning -t devr-disk-alert "$text" || true

if [[ -n "${DISK_ALERT_URL:-}" ]]; then
  # On stdin, not as an argument: the address is a secret and arguments show in the process list.
  printf 'url = "%s"\n' "$DISK_ALERT_URL" |
    curl -fsS -m 15 -K - -H 'Content-Type: application/json' \
      -d "{\"text\": \"$text\"}" >/dev/null || echo "The address did not accept the warning." >&2
fi

exit 1
