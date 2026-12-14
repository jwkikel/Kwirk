#!/usr/bin/env bash
# Prints a health report for the Kwirk stack, with secrets removed, for troubleshooting. Read-only: it
# changes nothing on the server. deploy/diagnose.ps1 copies it to the server and runs it for you:
#
#   deploy\diagnose.ps1 -Server kwirk
#
# or run it by hand in the deploy folder:   bash diagnose-remote.sh
#
# What is removed before anything is printed: passwords and keys in URLs, tokens, Authorization
# headers, anything named password/secret/key/token, long hex or base64 strings, and email addresses.
# The .env file is never printed: only which settings are set and how long they are (plus a short list
# of public values such as the domain). Still, read the report before you share it.

set -u
APP_DIR=${APP_DIR:-/opt/megaflair}
LOG_LINES=${LOG_LINES:-120}

# ---- redaction -------------------------------------------------------------------------------------
redact_secrets() {
  sed -E \
    -e 's#(://[^/:@[:space:]]+:)[^@[:space:]]+@#\1***@#g' \
    -e 's#(token=)[A-Za-z0-9_%-]+#\1***#Ig' \
    -e 's#(Bearer )[A-Za-z0-9._~+/=-]+#\1***#Ig' \
    -e 's#(authorization:[[:space:]]*).*#\1***#I' \
    -e 's#((password|passwd|secret|api[_-]?key|access[_-]?key|secret[_-]?key|token)[A-Za-z_]*["]?[=:][[:space:]]*["]?)[^"[:space:],}]+#\1***#Ig' \
    -e 's#[A-Fa-f0-9]{32,}#<hex-redacted>#g' \
    -e 's#[A-Za-z0-9_-]{40,}#<long-token-redacted>#g'
}
redact() {
  redact_secrets | sed -E 's#[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}#<email>#g'
}
# Run a command, merge its error output, redact, and never let a failure stop the report.
show() { { "$@" 2>&1 || echo "(command exited with status $?)"; } | redact; }
section() { printf '\n=== %s\n' "$1"; }
have() { command -v "$1" >/dev/null 2>&1; }

if [ "${1:-}" = "--self-test-redaction" ]; then # used by the tests: read stdin, write it redacted
  redact
  exit 0
fi

cd "$APP_DIR" 2>/dev/null || { echo "!! $APP_DIR does not exist on this server. Has server-prep been run?"; exit 1; }

echo "Kwirk diagnostic report"
echo "generated: $(date -u +%Y-%m-%dT%H:%M:%SZ) on $(hostname)"

section "System"
show uname -srm
. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME"
show uptime
free -m | awk 'NR==1 || /Mem:|Swap:/'
df -h / | awk 'NR==1 || NR==2'
[ -f /var/run/reboot-required ] && echo "REBOOT REQUIRED (a kernel or library update is waiting)" || echo "no reboot pending"
echo "upgradable packages: $( (apt list --upgradable 2>/dev/null | tail -n +2 | wc -l) || echo '?')"

section "Firewall and listening ports"
have ufw && show ufw status
have ss && show ss -tln

section "Docker"
if have docker; then
  show docker --version
  show docker compose version
  echo "docker service: $(systemctl is-active docker 2>/dev/null || echo unknown)"
  show docker system df
else
  echo "docker is NOT installed (run deploy/server-prep.sh)"
fi

section "Settings file (.env): which settings are set, never their values"
if [ -f .env ]; then
  echo "permissions: $(stat -c '%a %U' .env) (should be 600)"
  PUBLIC='SITE_ADDRESS APP_URL IMAGE_TAG MAIL_FROM CONTACT_EMAIL HTTP_PORT HTTPS_PORT'
  while IFS= read -r line; do
    case "$line" in ''|'#'*) continue ;; esac
    key=${line%%=*}; val=${line#*=}
    val=${val%\"}; val=${val#\"}
    if [ -z "$val" ]; then echo "  $key: EMPTY"
    elif printf ' %s ' "$PUBLIC" | grep -q " $key "; then echo "  $key: $(printf '%s' "$val" | redact_secrets)"
    else echo "  $key: set (${#val} characters)"
    fi
  done < .env
else
  echo "no .env in $APP_DIR (create it from deploy/.env.example)"
fi

section "Containers"
if have docker && [ -f docker-compose.yml ]; then
  show docker compose ps -a --format 'table {{.Service}}\t{{.Status}}\t{{.Image}}'
else
  echo "(no docker or no docker-compose.yml here)"
fi
echo
echo "images on this server:"
have docker && show docker images --format '{{.Repository}}:{{.Tag}}  {{.Size}}  {{.CreatedSince}}' | head -12

section "Public health, as seen from this server"
SITE=$(sed -n 's/^SITE_ADDRESS=//p' .env 2>/dev/null | head -1 | tr -d '"')
if [ -n "$SITE" ] && have curl; then
  echo "GET https://$SITE/api/v1/health (resolved to this server):"
  show curl -sS -k -m 15 --resolve "$SITE:443:127.0.0.1" "https://$SITE/api/v1/health"
  echo
  echo "certificate served for $SITE:"
  if have openssl; then
    echo | openssl s_client -connect 127.0.0.1:443 -servername "$SITE" 2>/dev/null | openssl x509 -noout -issuer -subject -dates 2>&1 | redact
  fi
else
  echo "(no SITE_ADDRESS in .env, or curl missing)"
fi

section "App error events (last 2000 log lines, counted by kind)"
if have docker && [ -f docker-compose.yml ]; then
  docker compose logs --no-color --tail=2000 app 2>&1 | grep '"level":"error"' | grep -o '"event":"[a-z_]*"' | sort | uniq -c | sort -rn | head -12
  echo "(an empty list above means no error events)"
fi

section "Database (counts only)"
if have docker && [ -f docker-compose.yml ]; then
  show docker compose exec -T db psql -U megaflair -d megaflair -tA -F ' = ' -c \
    "select 'migrations applied', count(*) from drizzle.__drizzle_migrations union all select 'users', count(*) from users union all select 'submissions', count(*) from submissions"
fi

section "Backups"
if have docker && [ -f docker-compose.yml ]; then
  echo "latest backup events:"
  docker compose logs --no-color --tail=500 backup 2>&1 | grep -E '"event":"(backup_ok|backup_failed|repo_init|backup_misconfigured|heartbeat_failed)"' | tail -5 | redact
  echo
  echo "snapshots in the repository:"
  { timeout 90 docker compose run --rm -T backup list 2>&1 || echo "(could not list: check RESTIC_REPOSITORY and the bucket keys)"; } | tail -12 | redact
fi

section "Maintenance job"
if have docker && [ -f docker-compose.yml ]; then
  docker compose logs --no-color --tail=300 maintenance 2>&1 | grep '\[maintenance\]' | tail -4 | redact
fi

if have docker && [ -f docker-compose.yml ]; then
  for svc in caddy app migrate db maintenance backup; do
    section "Log: $svc (last $LOG_LINES lines)"
    docker compose logs --no-color --tail="$LOG_LINES" "$svc" 2>&1 | redact
  done
fi

printf '\n=== End of report\n'
