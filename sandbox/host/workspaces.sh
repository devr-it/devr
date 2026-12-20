#!/bin/bash
# Backups and clean-up of the sandboxes' project volumes (devr-ws-<id>), on the runner host as root.
#
#   workspaces.sh backup [--only ID]
#       Saves every project's files, without what can be installed or built again.
#
#   workspaces.sh prune [--days 30] [--only ID] [--apply] [--delete-volumes]
#       For sandboxes nobody used for that long: saves the project's files, checks the copy
#       against the volume, then removes installed packages and caches from the volume.
#       With --delete-volumes the whole volume (and its stopped container) goes instead.
#       Without --apply it only says what it would do.
#
#   BACKUP_DIR   where copies go (default /var/backups/devr-sandboxes)
#   BACKUP_KEEP  nightly copies kept per project (default 7)
#   RESTIC_REPOSITORY  optional: `backup` also sends the files there (restic's own settings apply)
#
# To put a copy back: make sure the sandbox is stopped, then
#   tar -xzpf COPY.tar.gz -C "$(docker volume inspect -f '{{.Mountpoint}}' devr-ws-ID)"
set -euo pipefail
umask 077

dir="${BACKUP_DIR:-/var/backups/devr-sandboxes}"
keep="${BACKUP_KEEP:-7}"
stamp="$(date -u +%Y%m%d-%H%M%S)"

# Installed, downloaded or built: an install or build brings these back.
AGAIN=(.venv .cache .next .turbo .vite __pycache__ .pytest_cache .mypy_cache)

# node_modules too, except node_modules/.pglite: the starter apps keep their database there.
EXCLUDES=('--exclude=node_modules/[^.]*' '--exclude=node_modules/.[^p]*' '--exclude=node_modules/.p[^g]*')
for name in "${AGAIN[@]}"; do EXCLUDES+=("--exclude=$name"); done

die() { echo "$*" >&2; exit 2; }

[[ "$dir" == /?* ]] || die "BACKUP_DIR must be an absolute path."
[[ "$keep" =~ ^[1-9][0-9]*$ ]] || die "BACKUP_KEEP must be a number above 0."

volumes() {
  if [[ -n "$only" ]]; then
    docker volume inspect -f '{{.Name}}' "devr-ws-$only" 2>/dev/null || die "There is no sandbox $only."
  else
    docker volume ls -q --filter label=devr.sandbox=1 | grep '^devr-ws-' || true
  fi
}

# The volume's folder, only if it looks exactly like one (everything below runs as root on it).
folder() {
  local path
  path="$(docker volume inspect -f '{{.Mountpoint}}' "$1")"
  [[ "$path" == /*/"$1"/_data && -d "$path" && ! -L "$path" ]] || return 1
  echo "$path"
}

running() { [[ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null || echo false)" == true ]]; }

# copy FOLDER FILE: writes FILE only once it is complete and readable.
copy() {
  local status=0
  mkdir -p "$(dirname "$2")"
  tar -czpf "$2.part" "${EXCLUDES[@]}" -C "$1" . 2>"$2.log" || status=$?

  # 1: a file changed while it was read, normal in a running sandbox. Anything above is a failure.
  if (( status > 1 )) || ! tar -tzf "$2.part" >/dev/null 2>&1; then
    cat "$2.log" >&2
    rm -f "$2.part" "$2.log"
    return 1
  fi

  rm -f "$2.log"
  mv "$2.part" "$2"
}

backup() {
  local failed=0 done=0 list volume id path
  list="$(volumes)" || exit 2

  for volume in $list; do
    id="${volume#devr-ws-}"

    if ! path="$(folder "$volume")" || ! copy "$path" "$dir/nightly/$id/$stamp.tar.gz"; then
      echo "FAILED $id" >&2
      failed=$((failed + 1))
      continue
    fi

    if [[ -n "${RESTIC_REPOSITORY:-}" ]] &&
      ! restic backup -q --tag devr-sandbox --tag "$id" "${EXCLUDES[@]}" "$path"; then
      echo "FAILED $id (restic)" >&2
      failed=$((failed + 1))
    fi

    # Only after a good new copy: the oldest ones beyond BACKUP_KEEP.
    find "$dir/nightly/$id" -maxdepth 1 -name '*.tar.gz' | sort -r | tail -n "+$((keep + 1))" | xargs -r rm -f --
    done=$((done + 1))
  done

  echo "Saved $done projects in $dir/nightly, $failed failed."
  (( failed == 0 ))
}

# When the sandbox last ran, in seconds; now if that cannot be told.
last_ran() {
  local when
  when="$(docker inspect -f '{{if .State.FinishedAt}}{{.State.FinishedAt}}{{end}}' "$1" 2>/dev/null)" || { echo 0; return; }
  [[ "$when" == 0001-* ]] && when="$(docker inspect -f '{{.Created}}' "$1")"
  date -d "$when" +%s 2>/dev/null || date +%s
}

prune() {
  local list volume id path box saved size cutoff count=0 failed=0
  list="$(volumes)" || exit 2
  cutoff=$(($(date +%s) - days * 86400))
  (( apply )) || echo "Dry run: nothing is changed. Add --apply to do it."

  for volume in $list; do
    id="${volume#devr-ws-}"
    box="devr-sb-$id"
    path="$(folder "$volume")" || { echo "skipped $id: unexpected volume path" >&2; failed=$((failed + 1)); continue; }

    running "$box" && continue
    (( $(last_ran "$box") < cutoff )) || continue
    (( $(date -d "$(docker volume inspect -f '{{.CreatedAt}}' "$volume")" +%s) < cutoff )) || continue

    # Also nothing in it touched since (a volume whose container is gone has no other date).
    [[ -z "$(find "$path" -xdev \( -newermt "@$cutoff" -o -newerct "@$cutoff" \) -print -quit)" ]] || continue

    size="$(du -sxh "$path" | cut -f1)"
    count=$((count + 1))

    if (( ! apply )); then
      echo "would $( ((drop)) && echo 'save and delete' || echo 'save and slim down') $id ($size)"
      continue
    fi

    saved="$dir/archive/$id-$stamp.tar.gz"

    # The copy must hold the same files with the same contents as the volume, or nothing is removed.
    if ! copy "$path" "$saved" || ! tar -dzf "$saved" -C "$path" >/dev/null 2>&1 ||
      [[ "$(tar -tzf "$saved" | wc -l)" != "$(tar -cf - "${EXCLUDES[@]}" -C "$path" . | tar -tf - | wc -l)" ]]; then
      echo "FAILED $id: the copy does not match, nothing removed" >&2
      failed=$((failed + 1))
      continue
    fi

    # Someone may have opened the project meanwhile.
    if running "$box"; then
      echo "skipped $id: in use again"
      continue
    fi

    if (( drop )); then
      # Without --force these refuse a running container and a volume in use.
      if { ! docker inspect "$box" >/dev/null 2>&1 || docker rm "$box" >/dev/null; } && docker volume rm "$volume" >/dev/null; then
        docker network rm "$box" >/dev/null 2>&1 || true
        echo "deleted $id ($size), saved as $saved"
      else
        echo "FAILED $id: could not delete it; its copy is $saved" >&2
        failed=$((failed + 1))
      fi
    else
      local match=()
      for name in "${AGAIN[@]}"; do match+=(-o -name "$name"); done
      find "$path" -xdev -type d \( "${match[@]:1}" \) -prune -exec rm -rf -- {} +
      find "$path" -xdev -type d -name node_modules -prune -print0 |
        while IFS= read -r -d '' modules; do
          find "$modules" -mindepth 1 -maxdepth 1 ! -name '.pg*' -exec rm -rf -- {} +
        done
      echo "slimmed $id ($size -> $(du -sxh "$path" | cut -f1)), saved as $saved"
    fi
  done

  echo "$count sandboxes unused for $days days, $failed failed."
  (( failed == 0 ))
}

action="${1:-}"
[[ $# -gt 0 ]] && shift
only='' days=30 apply=0 drop=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --only) only="${2:-}"; [[ "$only" =~ ^[a-z0-9][a-z0-9-]{2,62}$ ]] || die "--only needs a sandbox id."; shift 2 ;;
    --days) days="${2:-}"; [[ "$days" =~ ^[0-9]+$ ]] || die "--days needs a number."; shift 2 ;;
    --apply) apply=1; shift ;;
    --delete-volumes) drop=1; shift ;;
    *) die "Unknown option: $1" ;;
  esac
done

case "$action" in
  backup) (( apply + drop == 0 )) || die "backup takes only --only."; backup ;;
  prune) prune ;;
  *) sed -n '2,23p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
