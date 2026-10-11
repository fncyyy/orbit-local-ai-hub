#!/usr/bin/env bash
set -euo pipefail

if [[ "${1:-}" == --help || "${1:-}" == -h ]]; then
  echo "Usage: sudo bash scripts/install-ubuntu.sh <user> [--root PATH] [user-installer options]"
  echo "Enables linger, then delegates to the user installer in that user's systemd session."
  exit 0
fi
[[ $EUID -eq 0 ]] || { echo "Use sudo for this wrapper, or run install-ubuntu-user.sh directly." >&2; exit 1; }
[[ "$(uname -s)" == Linux ]] || { echo "Linux with systemd is required." >&2; exit 2; }
orbit_user="${1:-}"
[[ -n "$orbit_user" ]] && id "$orbit_user" >/dev/null 2>&1 || { echo "Usage: sudo bash scripts/install-ubuntu.sh <user> [options]" >&2; exit 2; }
shift
orbit_uid="$(id -u "$orbit_user")"
[[ "$orbit_uid" != 0 ]] || { echo "Orbit must run as an unprivileged user." >&2; exit 2; }
orbit_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
installer_args=()
while (($#)); do
  case "$1" in
    --root) [[ $# -ge 2 ]] || { echo "--root requires a path" >&2; exit 2; }; orbit_root="$2"; shift 2 ;;
    *) installer_args+=("$1"); shift ;;
  esac
done
orbit_root="$(cd "$orbit_root" && pwd)"
orbit_home="$(getent passwd "$orbit_user" | cut -d: -f6)"
[[ -d "$orbit_home" ]] || { echo "The target user needs an existing home directory." >&2; exit 2; }
for unit in orbit-ui.service orbit-backend.service; do
  if systemctl is-active --quiet "$unit"; then
    echo "System-level $unit is already running. Migrate it manually before installing user services; nothing was stopped." >&2
    exit 3
  fi
done
loginctl enable-linger "$orbit_user"
systemctl start "user@$orbit_uid.service"
runtime_dir="/run/user/$orbit_uid"
[[ -S "$runtime_dir/bus" ]] || { echo "The user's D-Bus session is unavailable: $runtime_dir/bus" >&2; exit 3; }
runuser -u "$orbit_user" -- env \
  HOME="$orbit_home" XDG_RUNTIME_DIR="$runtime_dir" DBUS_SESSION_BUS_ADDRESS="unix:path=$runtime_dir/bus" \
  PATH="$PATH" ORBIT_NODE_PATH="${ORBIT_NODE_PATH:-$(command -v node || true)}" ORBIT_NPM_PATH="${ORBIT_NPM_PATH:-$(command -v npm || true)}" \
  bash "$orbit_root/scripts/install-ubuntu-user.sh" --root "$orbit_root" "${installer_args[@]}"
