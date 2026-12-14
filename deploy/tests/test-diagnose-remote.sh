#!/usr/bin/env bash
# Runs INSIDE a clean ubuntu:24.04 container (use: npm run test:deploy-scripts). Tests deploy/diagnose-remote.sh:
# the redaction rules, and a full run on a bare server that must leak nothing and change nothing.
set -uo pipefail
PASS=0; FAIL=0
ok()  { echo "  PASS  $*"; PASS=$((PASS+1)); }
bad() { echo "  FAIL  $*"; FAIL=$((FAIL+1)); }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }
red() { printf '%s\n' "$1" | bash /s/diagnose-remote.sh --self-test-redaction; }

echo "=== A. redaction removes secrets"
check "password in a database URL"  "[ \"\$(red 'postgres://megaflair:hunter2secret@db:5432/megaflair')\" = 'postgres://megaflair:***@db:5432/megaflair' ]"
check "smtp credentials in a URL"   "! red 'smtps://apikey:SG.abcDEF123@smtp.host:465' | grep -q 'abcDEF123'"
check "token in a link"             "[ \"\$(red 'GET /verify-email?token=AbC_dEf-123xyz')\" = 'GET /verify-email?token=***' ]"
check "bearer token"                "[ \"\$(red 'Authorization: Bearer abc.def.ghi')\" = 'Authorization: ***' ]"
check "password= pair"              "! red 'password=SuperSecret99' | grep -q SuperSecret99"
check "CRON_SECRET style pair"      "! red 'CRON_SECRET=0123456789abcdef0123456789abcdef' | grep -q 0123456789abcdef0123"
check "64-char hex (a key or hash)" "! red 'key 5f4dcc3b5aa765d61d8327deb882cf995f4dcc3b5aa765d61d8327deb882cf99 end' | grep -q 5f4dcc3b5aa7"
check "43-char url-safe token"      "! red 'id AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE x' | grep -q AbCdEfGhIjKlMnOp"
check "email address"               "[ \"\$(red 'sent to alice.smith+x@example.com ok')\" = 'sent to <email> ok' ]"
check "access_key / secret_key"     "! red 'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG' | grep -q wJalrXUtnFEMI"

echo "=== B. redaction keeps what a person needs to diagnose"
keep='{"time":"2026-12-02T19:08:35Z","level":"error","event":"mail_failed","kind":"email_verification","error":{"name":"Error","code":"EENVELOPE","responseCode":550}}'
check "structured log line unchanged" "[ \"\$(red '$keep')\" = '$keep' ]"
check "container status text unchanged" "[ \"\$(red 'Container megaflair-prod-app-1 Started')\" = 'Container megaflair-prod-app-1 Started' ]"
check "plain host and port unchanged" "[ \"\$(red 'tcp LISTEN 0 4096 0.0.0.0:443 0.0.0.0:*')\" = 'tcp LISTEN 0 4096 0.0.0.0:443 0.0.0.0:*' ]"

echo "=== C. a full run on a bare server (no docker): graceful, read-only, leaks nothing"
apt-get update -qq >/dev/null 2>&1; apt-get install -y -qq curl >/dev/null 2>&1
mkdir -p /opt/x
cat > /opt/x/.env <<'EOF'
SITE_ADDRESS=kwirk.app
APP_URL=https://kwirk.app
POSTGRES_PASSWORD=Pg9f8e7d6c5b4a39281706f5e4d3c2b1a
SMTP_URL=smtps://apikey:SG.supersecretsmtp@smtp.mailer.net:465
MAIL_FROM=Kwirk <no-reply@kwirk.app>
CRON_SECRET=cron0123456789abcdef0123456789abcd
CONTACT_EMAIL=contact@kwirk.app
RESTIC_PASSWORD=restic-passphrase-do-not-leak-1234
AWS_SECRET_ACCESS_KEY=awsSecretValueDoNotLeak
OPENAI_API_KEY=
IMAGE_TAG=abc1234
EOF
chmod 600 /opt/x/.env
find /opt/x -type f | sort | xargs md5sum > /tmp/before.md5
APP_DIR=/opt/x bash /s/diagnose-remote.sh > /tmp/report.txt 2>&1; rc=$?
find /opt/x -type f | sort | xargs md5sum > /tmp/after.md5
sed 's/^/    | /' /tmp/report.txt | sed -n '1,12p;/Settings file/,/Containers/p' | head -40
check "exits 0 even with no docker" "[ $rc -eq 0 ]"
check "ends with the end marker" "tail -1 /tmp/report.txt | grep -q '=== End of report'"
check "says docker is not installed" "grep -q 'docker is NOT installed' /tmp/report.txt"
check "shows the permissions of .env" "grep -q 'permissions: 600 root' /tmp/report.txt"
check "shows the public values (domain, tag)" "grep -q 'SITE_ADDRESS: kwirk.app' /tmp/report.txt && grep -q 'IMAGE_TAG: abc1234' /tmp/report.txt"
check "shows secrets only as length" "grep -q 'POSTGRES_PASSWORD: set (' /tmp/report.txt && grep -q 'OPENAI_API_KEY: EMPTY' /tmp/report.txt"
for secret in Pg9f8e7d6c5b4a39281706f5e4d3c2b1a SG.supersecretsmtp cron0123456789abcdef restic-passphrase awsSecretValueDoNotLeak; do
  check "report does not contain $secret" "! grep -q '$secret' /tmp/report.txt"
done
check "changed nothing under the app folder" "cmp -s /tmp/before.md5 /tmp/after.md5"
APP_DIR=/nope bash /s/diagnose-remote.sh > /tmp/missing.txt 2>&1; missing_rc=$?
check "a missing app folder gives a clear message and a non-zero exit" "grep -q 'does not exist' /tmp/missing.txt && [ $missing_rc -ne 0 ]"

echo; echo "RESULT: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
