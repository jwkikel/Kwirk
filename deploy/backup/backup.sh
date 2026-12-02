#!/bin/sh
# MegaFlair backups: the database (pg_dump) and the image files, each as a restic snapshot in an
# encrypted off-site repository. Run through the `backup` service (see ../docker-compose.yml).
#
#   megaflair-backup loop                    daily, forever (what the service runs)
#   megaflair-backup once                    one backup now
#   megaflair-backup list                    show snapshots
#   megaflair-backup restore-db FILE         write the newest database dump to FILE
#   megaflair-backup restore-images DIR      restore the newest image files into DIR
#   megaflair-backup check                   verify the repository's structure
#
# The database is dumped FIRST and the images second. Images newer than the dump are harmless (nothing
# points at them); images older than the dump would leave broken pictures, so this order matters.
#
# Retention: 14 daily and 3 weekly snapshots, so the oldest copy is roughly five weeks old. If your
# privacy policy says how long copies stay in backups, this is that number.
set -eu

DB_HOST=${DB_HOST:-db}
IMAGES_DIR=${IMAGES_DIR:-/images}
INTERVAL_HOURS=${BACKUP_INTERVAL_HOURS:-24}
export PGPASSWORD="${POSTGRES_PASSWORD:-}"

# One JSON object per line, like the app's logs, so the same alert rules work.
log() { # level event [detail]
  printf '{"time":"%s","level":"%s","service":"backup","event":"%s","detail":"%s"}\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" "$(printf '%s' "${3:-}" | tr -d '"\\' | tr '\n' ' ' | cut -c1-300)"
}

need() {
  for v in RESTIC_REPOSITORY RESTIC_PASSWORD POSTGRES_PASSWORD; do
    eval "val=\${$v:-}"
    if [ -z "$val" ]; then
      log error backup_misconfigured "$v is not set"
      return 1
    fi
  done
}

ensure_repo() {
  # `cat config` succeeds only when the repository exists and is readable, so a network problem is
  # reported as one, instead of being mistaken for "needs creating".
  if restic cat config >/dev/null 2>&1; then return 0; fi
  log info repo_init "creating the backup repository"
  restic init >/dev/null
}

run_once() {
  need
  ensure_repo

  dump=/tmp/megaflair.dump
  rm -f "$dump"
  pg_dump --host="$DB_HOST" --username=megaflair --format=custom --no-owner megaflair --file="$dump"
  restic backup --quiet --tag db --host megaflair "$dump"
  rm -f "$dump"

  restic backup --quiet --tag images --host megaflair "$IMAGES_DIR"

  # Keep 14 daily and 3 weekly snapshots of each, and remove the rest.
  restic forget --quiet --prune --host megaflair --tag db --keep-daily 14 --keep-weekly 3
  restic forget --quiet --prune --host megaflair --tag images --keep-daily 14 --keep-weekly 3

  log info backup_ok "database and images backed up"
  # Only after a fully successful run, so a missing ping always means "not working".
  if [ -n "${BACKUP_HEARTBEAT_URL:-}" ]; then
    curl -fsS -m 10 -o /dev/null "$BACKUP_HEARTBEAT_URL" || log warn heartbeat_failed "the backup worked but the ping could not be sent"
  fi
}

case "${1:-loop}" in
  once)
    run_once
    ;;
  loop)
    sleep "${BACKUP_FIRST_DELAY_SECONDS:-600}" # let the stack settle after a deploy
    while true; do
      if run_once; then
        sleep $((INTERVAL_HOURS * 3600))
      else
        log error backup_failed "will retry in one hour"
        sleep 3600
      fi
    done
    ;;
  list)
    need
    restic snapshots --host megaflair
    ;;
  restore-db)
    need
    out="${2:?usage: restore-db FILE}"
    restic dump latest --host megaflair --tag db /tmp/megaflair.dump >"$out"
    log info restore_db_written "$out"
    ;;
  restore-images)
    need
    dir="${2:?usage: restore-images DIR}"
    mkdir -p "$dir"
    restic restore latest --host megaflair --tag images --target "$dir"
    log info restore_images_written "$dir"
    ;;
  check)
    need
    restic check
    ;;
  *)
    echo "usage: megaflair-backup loop|once|list|restore-db FILE|restore-images DIR|check" >&2
    exit 2
    ;;
esac
