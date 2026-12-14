#!/usr/bin/env bash
# Runs INSIDE a clean ubuntu:24.04 container (use: npm run test:deploy-scripts). Exercises deploy/server-prep.sh,
# minus the steps that need a real machine: Docker, firewall, swap and the full upgrade.
set -uo pipefail
export DEBIAN_FRONTEND=noninteractive
PASS=0; FAIL=0
ok()  { echo "  PASS  $*"; PASS=$((PASS+1)); }
bad() { echo "  FAIL  $*"; FAIL=$((FAIL+1)); }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

apt-get update -qq >/dev/null 2>&1
apt-get install -y -qq openssh-server openssh-client >/dev/null 2>&1
export SKIP_DOCKER=1 SKIP_FIREWALL=1 SKIP_SWAP=1 SKIP_UPGRADE=1

echo "=== A. refuses to run when root has NO ssh key (would lock the owner out)"
rm -rf /root/.ssh
bash /s/server-prep.sh >/tmp/a.out 2>&1; rc=$?
check "exits non-zero" "[ $rc -ne 0 ]"
check "explains why" "grep -q 'no working SSH key' /tmp/a.out"
check "created no deploy user" "! id deploy >/dev/null 2>&1"
check "wrote no ssh hardening" "[ ! -e /etc/ssh/sshd_config.d/00-kwirk-hardening.conf ]"

echo "=== B. refuses an unusable key line"
mkdir -p /root/.ssh && echo "not a real key" > /root/.ssh/authorized_keys
bash /s/server-prep.sh >/tmp/b.out 2>&1; rc=$?
check "exits non-zero on a garbage key" "[ $rc -ne 0 ]"
check "still no deploy user" "! id deploy >/dev/null 2>&1"

echo "=== C. normal run with a real key"
ssh-keygen -t ed25519 -N '' -f /tmp/k -q -C owner@pc
cp /tmp/k.pub /root/.ssh/authorized_keys
bash /s/server-prep.sh >/tmp/c.out 2>&1; rc=$?
tail -22 /tmp/c.out | sed 's/^/    | /'
check "exits 0" "[ $rc -eq 0 ]"
check "deploy user exists" "id deploy >/dev/null 2>&1"
check "deploy has the owner's key" "grep -qF \"\$(cut -d' ' -f1,2 /tmp/k.pub)\" /home/deploy/.ssh/authorized_keys"
check "authorized_keys is 600, owned by deploy" "[ \"\$(stat -c '%a %U' /home/deploy/.ssh/authorized_keys)\" = '600 deploy' ]"
check ".ssh is 700" "[ \"\$(stat -c '%a' /home/deploy/.ssh)\" = '700' ]"
check "deploy is NOT in sudo (docker group only when docker is installed)" "! id -nG deploy | grep -qw sudo"
check "sshd config validates" "sshd -t"
sshd -T > /tmp/eff.txt 2>/dev/null
check "passwords are off, effectively" "grep -q '^passwordauthentication no' /tmp/eff.txt"
check "keyboard-interactive is off" "grep -q '^kbdinteractiveauthentication no' /tmp/eff.txt"
check "root may use keys but not passwords" "grep -q '^permitrootlogin without-password' /tmp/eff.txt"
check "hardening file is read first (00-)" "ls /etc/ssh/sshd_config.d/ | head -1 | grep -q '^00-kwirk'"
check "auto-updates configured" "grep -q 'Unattended-Upgrade \"1\"' /etc/apt/apt.conf.d/20auto-upgrades"
check "auto-reboot at 04:30" "grep -q '04:30' /etc/apt/apt.conf.d/52kwirk-unattended-upgrades"
check "app folder exists, owned by deploy" "[ \"\$(stat -c '%U' /opt/megaflair)\" = deploy ] && [ -d /opt/megaflair/backup ]"

echo "=== D. a cloud image's own file that ENABLES passwords must not win"
cat > /etc/ssh/sshd_config.d/50-cloud-init.conf <<'EOF'
PasswordAuthentication yes
EOF
bash /s/server-prep.sh >/tmp/d.out 2>&1; rc=$?
check "still exits 0" "[ $rc -eq 0 ]"
sshd -T > /tmp/eff.txt 2>/dev/null
check "passwords STILL off (our file is read first)" "grep -q '^passwordauthentication no' /tmp/eff.txt"

echo "=== E. running it again changes nothing (idempotent)"
before=$(md5sum /home/deploy/.ssh/authorized_keys /etc/ssh/sshd_config.d/00-kwirk-hardening.conf /etc/apt/apt.conf.d/52kwirk-unattended-upgrades | md5sum)
cnt_before=$(wc -l < /home/deploy/.ssh/authorized_keys)
bash /s/server-prep.sh >/tmp/e.out 2>&1; rc=$?
after=$(md5sum /home/deploy/.ssh/authorized_keys /etc/ssh/sshd_config.d/00-kwirk-hardening.conf /etc/apt/apt.conf.d/52kwirk-unattended-upgrades | md5sum)
check "exits 0 again" "[ $rc -eq 0 ]"
check "files byte-identical after a second run" "[ '$before' = '$after' ]"
check "no duplicate key lines (was $cnt_before)" "[ \"\$(wc -l < /home/deploy/.ssh/authorized_keys)\" = '$cnt_before' ]"
check "says the user already exists" "grep -q 'already exists' /tmp/e.out"

echo "=== F. a root key with a forced command (as some clouds add) is skipped, not copied"
echo "command=\"echo please use the other user\",no-pty $(cat /tmp/k.pub)" > /root/.ssh/authorized_keys
rm -rf /home/deploy/.ssh/authorized_keys
bash /s/server-prep.sh >/tmp/f.out 2>&1; rc=$?
check "refuses (only key is restricted)" "[ $rc -ne 0 ]"
check "says it skipped a restricted line" "grep -q 'skipping a restricted key' /tmp/f.out"

echo; echo "RESULT: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
