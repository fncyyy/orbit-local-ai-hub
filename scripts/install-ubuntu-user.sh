#!/usr/bin/env bash
set -euo pipefail

orbit_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
serve_port=""
setup_args=()

usage() {
  cat <<'HELP'
Usage: bash scripts/install-ubuntu-user.sh [--root PATH] [--tailscale-port NUMBER] [setup options]
Installs npm-locked dependencies, builds Orbit, and starts its UI/backend as user services.
The inference user unit is installed but never enabled, started, stopped, or restarted.
All setup.mjs options except --render-units/--only-llama are accepted (see npm run setup -- --help).
Existing JSON and unit files are preserved; --replace-units backs up differing unit files.
Tailscale Serve is optional and configured only when --tailscale-port is explicitly supplied.
HELP
}

while (($#)); do
  case "$1" in
    --help|-h) usage; exit 0 ;;
    --root) [[ $# -ge 2 ]] || { echo "--root requires a path" >&2; exit 2; }; orbit_root="$2"; shift 2 ;;
    --tailscale-port) [[ $# -ge 2 ]] || { echo "--tailscale-port requires a port" >&2; exit 2; }; serve_port="$2"; shift 2 ;;
    --render-units|--only-llama) echo "$1 is managed by the installer" >&2; exit 2 ;;
    *) setup_args+=("$1"); shift ;;
  esac
done

[[ $EUID -ne 0 ]] || { echo "Run as the Orbit user, or use install-ubuntu.sh <user>." >&2; exit 2; }
[[ "$(uname -s)" == Linux ]] || { echo "The service installer requires Linux with systemd user services." >&2; exit 2; }
orbit_root="$(cd "$orbit_root" && pwd)"
cd "$orbit_root"
node_path="${ORBIT_NODE_PATH:-$(command -v node || true)}"
npm_path="${ORBIT_NPM_PATH:-$(command -v npm || true)}"
[[ -x "$node_path" && -x "$npm_path" ]] || { echo "Node.js >=22.13 and npm are required (ORBIT_NODE_PATH/ORBIT_NPM_PATH may override)." >&2; exit 3; }
"$node_path" -e 'const [major,minor]=process.versions.node.split(".").map(Number); if(major<22 || (major===22 && minor<13)) process.exit(1)' || { echo "Orbit requires Node.js >=22.13." >&2; exit 3; }
export PATH="$(dirname "$node_path"):$PATH"
export ORBIT_NODE_PATH="$node_path"

# Validate all setup arguments before installing packages or changing service state.
"$node_path" --input-type=module -e 'const {pathToFileURL}=await import("node:url"); const {parseSetupArgs}=await import(pathToFileURL(process.argv[1])); const {setupOptions}=await import(pathToFileURL(process.argv[2])); setupOptions(parseSetupArgs(process.argv.slice(3)));' \
  "$orbit_root/scripts/setup.mjs" "$orbit_root/scripts/setup-config.mjs" --root "$orbit_root" "${setup_args[@]}"

if [[ -n "$serve_port" ]]; then
  [[ "$serve_port" =~ ^[0-9]+$ ]] && (( 10#$serve_port >= 1 && 10#$serve_port <= 65535 )) || { echo "Tailscale port must be 1-65535." >&2; exit 2; }
  command -v tailscale >/dev/null || { echo "Install and connect Tailscale before using --tailscale-port." >&2; exit 3; }
  setup_args+=(--require-identity)
fi

command -v systemctl >/dev/null || { echo "systemctl is required." >&2; exit 3; }
systemctl --user show-environment >/dev/null || { echo "No user systemd session. Log in as this user, or use the root wrapper to enable linger." >&2; exit 3; }
for unit in orbit-ui.service orbit-backend.service; do
  if systemctl is-active --quiet "$unit"; then
    echo "Existing system-level $unit is active. Schedule a manual migration before installing user services; it has been left running." >&2
    exit 3
  fi
done

"$npm_path" --prefix "$orbit_root" ci --ignore-scripts --no-audit --no-fund
"$npm_path" --prefix "$orbit_root" run build
setup_output="$("$node_path" "$orbit_root/scripts/setup.mjs" --root "$orbit_root" "${setup_args[@]}" --strict-units --render-units "$HOME/.config/systemd/user")" || { printf '%s\n' "$setup_output"; exit 4; }
printf '%s\n' "$setup_output"
systemctl --user daemon-reload
for unit in orbit-ui.service orbit-backend.service; do
  if [[ "$setup_output" == *"replaced: $HOME/.config/systemd/user/$unit"* ]] && systemctl --user is-active --quiet "$unit"; then
    echo "Replaced $unit was already active and remains running with its old settings. Apply the new settings manually before rerunning installation: systemctl --user restart orbit-ui.service orbit-backend.service" >&2
    exit 4
  fi
done
systemctl --user enable orbit-ui.service orbit-backend.service
# start is deliberately idempotent: rerunning installation never restarts active services.
systemctl --user start orbit-ui.service orbit-backend.service

if [[ -n "$serve_port" ]]; then
  backend_port="${ORBIT_PORT:-9472}"
  for ((index=0; index<${#setup_args[@]}; index++)); do
    [[ "${setup_args[index]}" != --backend-port ]] || backend_port="${setup_args[index+1]}"
  done
  tailscale serve --https="$serve_port" --bg --yes "http://127.0.0.1:$backend_port"
fi

echo "Orbit user services installed. Inference has not been started."
echo "Inspect: systemctl --user status orbit-ui.service orbit-backend.service"
echo "Changed an existing config/unit? Apply when ready: systemctl --user restart orbit-ui.service orbit-backend.service"
