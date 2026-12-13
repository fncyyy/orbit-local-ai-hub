#!/usr/bin/env bash
set -euo pipefail

orbit_host="${1:-}"
orbit_user="${2:-$USER}"

if [[ "$orbit_host" == --help || "$orbit_host" == -h ]]; then
  echo "Usage: ./scripts/configure-tailnet-direct.sh <this-machine-tailscale-ip> [login-user]"
  echo "Creates a private Basic-auth environment and user backend drop-in, then restarts only orbit-backend."
  exit 0
fi

if [[ -z "$orbit_host" ]]; then
  echo "Usage: ./scripts/configure-tailnet-direct.sh <tailscale-ip> [login-user]" >&2
  exit 2
fi
[[ "$orbit_user" =~ ^[A-Za-z0-9_.@-]+$ ]] || { echo "Login user must be a plain identifier." >&2; exit 2; }
[[ "$(uname -s)" == Linux && $EUID -ne 0 ]] || { echo "Run as the Orbit user on Linux." >&2; exit 2; }

tailscale_host="$(tailscale ip -4 | head -n 1)"
if [[ -z "$tailscale_host" || "$orbit_host" != "$tailscale_host" ]]; then
  echo "$orbit_host is not this machine's active Tailscale IPv4 address ($tailscale_host)." >&2
  exit 3
fi

if ! command -v openssl >/dev/null 2>&1; then
  echo "OpenSSL is required to generate the Orbit login secret." >&2
  exit 4
fi

config_dir="$HOME/.config/orbit"
env_file="$config_dir/direct.env"
password="$(openssl rand -hex 18)"

mkdir -p "$config_dir"
umask 077
printf 'ORBIT_HOST=%s\nORBIT_REQUIRE_TAILSCALE_IDENTITY=false\nORBIT_BASIC_AUTH_USER=%s\nORBIT_BASIC_AUTH_PASSWORD=%s\n' \
  "$orbit_host" "$orbit_user" "$password" > "$env_file"

dropin_dir="$HOME/.config/systemd/user/orbit-backend.service.d"
mkdir -p "$dropin_dir"
printf '[Service]\nEnvironmentFile="%%h/.config/orbit/direct.env"\n' > "$dropin_dir/20-direct.conf"

systemctl --user daemon-reload
systemctl --user restart orbit-backend.service

backend_pid="$(systemctl --user show orbit-backend.service --property MainPID --value)"
[[ "$backend_pid" =~ ^[1-9][0-9]*$ && -r "/proc/$backend_pid/environ" ]] || {
  echo "Backend restarted, but its effective port could not be read. Check systemctl --user status orbit-backend." >&2
  exit 5
}
backend_port=9472
while IFS= read -r -d '' backend_env; do
  if [[ "$backend_env" == ORBIT_PORT=* ]]; then backend_port="${backend_env#ORBIT_PORT=}"; fi
done < "/proc/$backend_pid/environ"
[[ "$backend_port" =~ ^[0-9]+$ ]] && (( 10#$backend_port >= 1 && 10#$backend_port <= 65535 )) || {
  echo "Backend has an invalid ORBIT_PORT; check the installed service environment." >&2
  exit 5
}

echo "Orbit direct Tailnet login"
echo "URL: http://$orbit_host:$backend_port"
echo "Username: $orbit_user"
echo "Password: $password"
