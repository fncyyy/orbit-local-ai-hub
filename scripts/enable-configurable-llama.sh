#!/usr/bin/env bash
set -euo pipefail
orbit_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node_path="${ORBIT_NODE_PATH:-$(command -v node || true)}"
[[ -x "$node_path" ]] || { echo "Node.js is required." >&2; exit 2; }
if [[ "${1:-}" == --help ]]; then
  echo "Usage: bash scripts/enable-configurable-llama.sh [setup.mjs options]"
  echo "Explicitly migrates legacy config and backs up/replaces the inference user unit."
  echo "No services are started, stopped, or restarted. Run setup.mjs --help for options."
  exit 0
fi
"$node_path" "$orbit_root/scripts/setup.mjs" "$@" --upgrade --replace-units --only-llama --render-units "$HOME/.config/systemd/user"
systemctl --user daemon-reload
echo "Apply backend configuration when ready: systemctl --user restart orbit-backend.service"
echo "Apply the launcher to inference when ready: systemctl --user restart <configured-inference-unit>"
