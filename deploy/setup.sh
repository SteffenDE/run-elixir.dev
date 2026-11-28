#!/bin/bash
# Set up deploys on the production machine, from a clone of the repository
# that the backend then runs from (deploy.md):
#
#   sudo deploy/setup.sh
#
# Run again, it updates what it installed and keeps what it made. It sets
# up:
#
# - the user `deploy`, the site's directory (SITE), playground-deploy at
#   /usr/local/bin, run-elixir-backend at /usr/local/sbin and
#   /etc/playground-deploy.env;
# - the sudoers rule that lets `deploy` run run-elixir-backend as root;
# - the CI's deploy key in deploy's authorized_keys, limited to
#   playground-deploy (and with DEPLOY_FROM, to those addresses).
#
# Asked for the first time (or given in the environment): DOMAIN,
# USERCONTENT, SITE, BACKEND_IMAGE, and DEPLOY_KEY, the public half of the
# key whose private half is the repository's secret DEPLOY_SSH_KEY.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
CLONE=$(cd "$HERE/.." && pwd)
[ "$(id -u)" = 0 ] || { echo "setup.sh: run it as root (sudo)" >&2; exit 1; }

DEPLOY_ENV=/etc/playground-deploy.env
DOCKER_DIR=/etc/run-elixir-backend/docker

say() { echo "setup.sh: $*"; }

# A setting: the environment's, the saved one, or asked (with a default).
setting() {
  local name=$1 default=$2 file=$3 question=$4 value
  value=${!name:-}
  if [ -z "$value" ] && [ -f "$file" ]; then
    value=$(sed -n "s/^$name=//p" "$file" | tail -n 1)
  fi
  if [ -z "$value" ]; then
    if [ -t 0 ]; then
      read -r -p "$question [$default]: " value
    fi
    value=${value:-$default}
  fi
  printf -v "$name" '%s' "$value"
}

# name=value into an env file, unless it has one.
keep() {
  grep -q "^$2=" "$1" || echo "$2=$3" >> "$1"
}

# --- Packages -------------------------------------------------------------
need=()
for pair in rsync:rsync rrsync:rsync curl:curl git:git sudo:sudo; do
  command -v "${pair%%:*}" >/dev/null || need+=("${pair#*:}")
done
if [ ${#need[@]} -gt 0 ]; then
  command -v apt-get >/dev/null || { echo "setup.sh: install ${need[*]} (no apt-get here)" >&2; exit 1; }
  say "installing ${need[*]}"
  apt-get update -q
  DEBIAN_FRONTEND=noninteractive apt-get install -yq --no-install-recommends "${need[@]}"
fi
docker compose version >/dev/null 2>&1 || { echo "setup.sh: the backend needs Docker with compose" >&2; exit 1; }
[ -e /dev/kvm ] || { echo "setup.sh: no /dev/kvm: the backend's builds need KVM" >&2; exit 1; }

# --- The settings ---------------------------------------------------------
# The registry from the clone's remote (ssh://git@HOST:PORT/OWNER/…,
# git@HOST:OWNER/…, https://HOST/OWNER/…).
remote=$(git -c safe.directory='*' -C "$CLONE" remote get-url origin 2>/dev/null || true)
image=$(sed -E 's#^(https?://|ssh://)?([^@/]*@)?([^:/]+)(:[0-9]+)?[:/]([^/]+)/.*#\3/\5/run-elixir-backend#' <<<"$remote")
setting DOMAIN run-elixir.dev "$DEPLOY_ENV" "The apex: every page (docs/frames.md)"
setting USERCONTENT run-elixir-usercontent.org "$DEPLOY_ENV" "The usercontent domain, another registrable domain: what projects' code runs"
setting SITE "/srv/playground/${DOMAIN%%.*}" "$DEPLOY_ENV" "The site's directory (Caddy's root is its current/)"
setting BACKEND_IMAGE "$image" "$DEPLOY_ENV" "The backend's image, as CI pushes it (without a tag)"
if [ ! -f "$DEPLOY_ENV" ]; then
  cat > "$DEPLOY_ENV" <<EOF
# playground-deploy's and run-elixir-backend's settings (their headers list
# them all).
SITE=$SITE
DOMAIN=$DOMAIN
USERCONTENT=$USERCONTENT
# Cloudflare, to purge the pages: a token with Zone → Cache Purge only.
#CF_ZONE_ID=
#CF_API_TOKEN=
EOF
fi
keep "$DEPLOY_ENV" USERCONTENT "$USERCONTENT"
keep "$DEPLOY_ENV" BACKEND_DIR "$CLONE"
keep "$DEPLOY_ENV" BACKEND_IMAGE "$BACKEND_IMAGE"
id deploy >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/deploy --shell /bin/bash deploy
chown root:deploy "$DEPLOY_ENV"
chmod 640 "$DEPLOY_ENV"

# --- The scripts ----------------------------------------------------------
install -d -o deploy -g deploy -m 755 "$SITE" "$SITE/releases"
install -m 755 "$HERE/server/playground-deploy" /usr/local/bin/playground-deploy
install -m 755 "$HERE/server/run-elixir-backend" /usr/local/sbin/run-elixir-backend
rule=$(mktemp)
echo 'deploy ALL=(root) NOPASSWD: /usr/local/sbin/run-elixir-backend' > "$rule"
visudo -cqf "$rule"
install -m 440 "$rule" /etc/sudoers.d/playground-deploy
rm "$rule"
install -d -m 700 "$DOCKER_DIR"
say "playground-deploy installed; the site goes to $SITE/current, the backend runs from $CLONE"

# --- The deploy key -------------------------------------------------------
install -d -o deploy -g deploy -m 700 /var/lib/deploy/.ssh
keys=/var/lib/deploy/.ssh/authorized_keys
touch "$keys"
setting DEPLOY_KEY "" /dev/null "The deploy key's public half (ssh-ed25519 AAAA…; empty: keep the keys)"
if [ -n "$DEPLOY_KEY" ] && ! grep -qF "$(cut -d' ' -f2 <<<"$DEPLOY_KEY")" "$keys"; then
  options='command="/usr/local/bin/playground-deploy",restrict'
  [ -n "${DEPLOY_FROM:-}" ] && options="from=\"$DEPLOY_FROM\",$options"
  echo "$options $DEPLOY_KEY" >> "$keys"
fi
chown deploy:deploy "$keys"
chmod 600 "$keys"

ssh_port=$(sshd -T 2>/dev/null | sed -n 's/^port //p' | head -n 1)
cat <<EOF

Done. Still to do by hand:
- The registry's login, with a token that can only read packages:
    sudo DOCKER_CONFIG=$DOCKER_DIR docker login ${BACKEND_IMAGE%%/*}
- The backend's .env in $CLONE/backend (docs/backend.md).
- Caddy's root: $SITE/current (docs/deploy.md).
- Cloudflare's CF_ZONE_ID and CF_API_TOKEN in $DEPLOY_ENV, if wanted.
- The repository's variables PLAYGROUND_DOMAIN=$DOMAIN,
  PLAYGROUND_USERCONTENT=$USERCONTENT and DEPLOY_TARGET=deploy@$(hostname -f),
  and its secrets DEPLOY_SSH_KEY, REGISTRY_TOKEN and DEPLOY_KNOWN_HOSTS:
    ssh-keyscan -t ed25519 -p ${ssh_port:-22} $(hostname -f)
EOF
