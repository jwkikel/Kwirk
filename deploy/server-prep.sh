#!/usr/bin/env bash
# Prepares a fresh Ubuntu 24.04 (x86-64) server to run the Kwirk stack. Run it ONCE, as root, over SSH:
#
#   scp deploy/server-prep.sh root@kwirk:/tmp/
#   ssh root@kwirk "bash /tmp/server-prep.sh"
#
# Safe to run again: every step checks what is already done and changes only what is missing.
# It will not lock you out: it refuses to turn off password logins unless a working SSH key is already
# installed for both root and the deploy user, and it validates the SSH configuration before reloading it.
#
# What it does:
#   1. installs all updates, and turns on automatic security updates (with an automatic reboot at
#      04:30 only when an update needs one; the stack restarts itself afterwards)
#   2. creates the `deploy` user and gives it root's authorised SSH keys
#   3. installs Docker Engine and the Compose plugin from Docker's official apt repository
#   4. turns on the firewall: SSH, HTTP and HTTPS only
#   5. hardens SSH: key logins only, no passwords
#   6. adds a 2 GB swap file, so a burst of image processing cannot kill the app
#   7. creates /opt/megaflair for the stack
#
# Settings (environment variables, all optional):
#   DEPLOY_USER   the deploy account                    (default: deploy)
#   APP_DIR       where the stack lives                 (default: /opt/megaflair)
#   SWAP_MB       swap file size                        (default: 2048)
#   SKIP_DOCKER=1 SKIP_FIREWALL=1 SKIP_SWAP=1 SKIP_UPGRADE=1   skip a step (used by the tests)

set -euo pipefail
trap 'echo; echo "!! FAILED at line $LINENO. Nothing after that line was done. Fix the cause and run the script again." >&2' ERR

DEPLOY_USER=${DEPLOY_USER:-deploy}
APP_DIR=${APP_DIR:-/opt/megaflair}
SWAP_MB=${SWAP_MB:-2048}
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a

say()  { printf '\n==> %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
die()  { printf '\n!! %s\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------------------------------------------
say "Checking this is the right kind of server"
[ "$(id -u)" -eq 0 ] || die "Run this as root (ssh root@...)."
. /etc/os-release
[ "${ID:-}" = "ubuntu" ] || die "This script is written for Ubuntu (found: ${PRETTY_NAME:-unknown})."
note "OS: ${PRETTY_NAME}"
[ "${VERSION_ID:-}" = "24.04" ] || note "NOTE: written for 24.04; ${VERSION_ID:-?} should work, but is untested."
arch=$(uname -m)
[ "$arch" = "x86_64" ] || die "This server is $arch. The Kwirk image is built for x86-64 (amd64). Create an x86-64 server instead."
note "Architecture: $arch (x86-64): good"

# A key must already be installed for root, or turning off passwords later would lock you out.
valid_keys_in() { # file -> prints each valid, unrestricted public key line
  [ -s "$1" ] || return 0
  local line tmp
  tmp=$(mktemp)
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue ;; esac
    case "$line" in command=*|no-port-forwarding*|restrict*) note "skipping a restricted key line in $1" >&2; continue ;; esac
    printf '%s\n' "$line" > "$tmp"
    if ssh-keygen -l -f "$tmp" >/dev/null 2>&1; then printf '%s\n' "$line"; fi
  done < "$1"
  rm -f "$tmp"
}
ROOT_KEYS=$(valid_keys_in /root/.ssh/authorized_keys || true)
[ -n "$ROOT_KEYS" ] || die "root has no working SSH key in /root/.ssh/authorized_keys. Log in as root WITH your key, so the script can carry it to the deploy user and then safely turn off password logins."
note "root has $(printf '%s\n' "$ROOT_KEYS" | wc -l | tr -d ' ') SSH key(s): good"

# ---------------------------------------------------------------------------------------------------
if [ "${SKIP_UPGRADE:-0}" != "1" ]; then
  say "Installing updates"
  apt-get update -y
  apt-get -y -o Dpkg::Options::=--force-confold upgrade
fi
say "Installing the tools this script needs"
apt-get install -y --no-install-recommends ca-certificates curl gnupg ufw unattended-upgrades openssh-client

say "Turning on automatic security updates"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
cat > /etc/apt/apt.conf.d/52kwirk-unattended-upgrades <<'EOF'
// Managed by server-prep.sh. Reboot only when an update requires it (a new kernel), at a quiet hour.
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";
EOF
note "security updates install daily; a needed reboot happens at 04:30 (the stack restarts by itself)"

# ---------------------------------------------------------------------------------------------------
say "Creating the '$DEPLOY_USER' user"
if id "$DEPLOY_USER" >/dev/null 2>&1; then
  note "already exists"
else
  adduser --disabled-password --gecos "" "$DEPLOY_USER" >/dev/null
  note "created"
fi
home=$(getent passwd "$DEPLOY_USER" | cut -d: -f6)
install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$home/.ssh"
ak="$home/.ssh/authorized_keys"
touch "$ak"
added=0
while IFS= read -r line; do
  [ -z "$line" ] && continue
  if ! grep -qxF "$line" "$ak"; then printf '%s\n' "$line" >> "$ak"; added=$((added + 1)); fi
done <<< "$ROOT_KEYS"
chown "$DEPLOY_USER:$DEPLOY_USER" "$ak"; chmod 600 "$ak"
[ -n "$(valid_keys_in "$ak")" ] || die "The deploy user has no working SSH key after copying. Stopping before anything could lock you out."
note "$DEPLOY_USER can log in with the same key(s) as root ($added added this run)"

# ---------------------------------------------------------------------------------------------------
if [ "${SKIP_DOCKER:-0}" != "1" ]; then
  say "Installing Docker"
  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    note "already installed: $(docker --version)"
  else
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" > /etc/apt/sources.list.d/docker.list
    apt-get update -y
    apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  fi
  # Keep container logs from filling the disk (the Compose file also limits its own services).
  if [ ! -e /etc/docker/daemon.json ]; then
    mkdir -p /etc/docker
    cat > /etc/docker/daemon.json <<'EOF'
{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "5" } }
EOF
    systemctl restart docker
    note "set Docker log rotation"
  fi
  systemctl enable --now docker >/dev/null 2>&1 || true
  usermod -aG docker "$DEPLOY_USER"
  note "$DEPLOY_USER is in the docker group (which is equivalent to root on this server)"
fi

# ---------------------------------------------------------------------------------------------------
if [ "${SKIP_FIREWALL:-0}" != "1" ]; then
  say "Turning on the firewall (SSH, HTTP and HTTPS only)"
  ufw default deny incoming >/dev/null
  ufw default allow outgoing >/dev/null
  ufw allow 22/tcp >/dev/null      # allowed BEFORE enabling, so this session cannot be cut off
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  ufw allow 443/udp >/dev/null    # HTTP/3
  ufw --force enable >/dev/null
  note "$(ufw status | head -1)"
  note "Docker publishes only the ports in the Compose file (80 and 443); the database and app are not published."
fi

# ---------------------------------------------------------------------------------------------------
say "Hardening SSH (keys only, no passwords)"
mkdir -p /etc/ssh/sshd_config.d
# Named 00- so it is read FIRST: sshd uses the first value it sees, and cloud images ship files
# (such as 50-cloud-init.conf) that would otherwise win.
cat > /etc/ssh/sshd_config.d/00-kwirk-hardening.conf <<'EOF'
# Managed by server-prep.sh
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
PubkeyAuthentication yes
X11Forwarding no
MaxAuthTries 4
LoginGraceTime 30
ClientAliveInterval 300
ClientAliveCountMax 2
EOF
mkdir -p /run/sshd
if ! sshd -t; then
  rm -f /etc/ssh/sshd_config.d/00-kwirk-hardening.conf
  die "The SSH configuration did not validate, so the hardening file was removed and SSH is unchanged."
fi
effective=$(sshd -T 2>/dev/null | grep -E '^(passwordauthentication|permitrootlogin|kbdinteractiveauthentication) ' | tr '\n' ' ')
case "$effective" in
  *"passwordauthentication no"*) ;;
  *) die "sshd would still allow password logins (effective settings: $effective). Another file overrides ours; check /etc/ssh/sshd_config.d/." ;;
esac
note "effective: $effective"
if [ -d /run/systemd/system ]; then
  systemctl reload ssh 2>/dev/null || systemctl reload sshd
  note "SSH reloaded (your current session stays open)"
else
  note "(no systemd here, so SSH was not reloaded; this is only expected in a test container)"
fi

# ---------------------------------------------------------------------------------------------------
if [ "${SKIP_SWAP:-0}" != "1" ]; then
  say "Adding swap"
  if swapon --show --noheadings | grep -q .; then
    note "swap already present: $(swapon --show --noheadings | awk '{print $1, $3}' | tr '\n' ' ')"
  else
    fallocate -l "${SWAP_MB}M" /swapfile
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
    swapon /swapfile
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
    echo 'vm.swappiness=10' > /etc/sysctl.d/99-kwirk.conf
    sysctl -q -p /etc/sysctl.d/99-kwirk.conf
    note "added ${SWAP_MB} MB"
  fi
fi

# ---------------------------------------------------------------------------------------------------
say "Creating the stack folder"
install -d -m 755 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$APP_DIR" "$APP_DIR/backup"
note "$APP_DIR (owned by $DEPLOY_USER)"

# ---------------------------------------------------------------------------------------------------
say "Summary"
if [ "${SKIP_DOCKER:-0}" != "1" ]; then
  note "$(docker --version)"
  note "$(docker compose version)"
fi
[ "${SKIP_FIREWALL:-0}" = "1" ] || note "firewall: $(ufw status | head -1)"
note "memory: $(free -m | awk '/Mem:/ {print $2 " MB"}'), swap: $(free -m | awk '/Swap:/ {print $2 " MB"}'), disk free: $(df -h / | awk 'NR==2 {print $4}')"
if [ -f /var/run/reboot-required ]; then
  note "A REBOOT IS NEEDED (a kernel update was installed). Run: reboot   (then wait a minute)"
else
  note "no reboot needed"
fi
cat <<EOF

DONE. Before you close this root session, open a SECOND terminal and check that the deploy user works:

    ssh ${DEPLOY_USER}@<this server>        then run:   docker ps

If that works you can close this session. Next: create the settings file on the server
($APP_DIR/.env, from deploy/.env.example), then run deploy/ship.ps1 from your deploy machine.
EOF
