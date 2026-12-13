#!/usr/bin/env bash
set -euo pipefail
orbit_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node_path="${ORBIT_NODE_PATH:-$(command -v node || true)}"
[[ -x "$node_path" ]] || { echo "Node.js is required." >&2; exit 2; }
exec "$node_path" "$orbit_root/scripts/adopt-llama.mjs" "$@"
