#!/usr/bin/env bash
set -euo pipefail
orbit_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node_path="${ORBIT_NODE_PATH:-$(command -v node || true)}"
config_path="${1:?Usage: launch-llama-from-config.sh /absolute/path/to/llama-launch.json}"
[[ $# -eq 1 ]] || { echo "Specify exactly one launch config path." >&2; exit 2; }
# A sentinel keeps the array defined on Bash 3.2 even if validation emits nothing.
launch_values=(sentinel)
if [[ -x "$node_path" ]]; then
  while IFS= read -r -d '' launch_value; do
    launch_values+=("$launch_value")
  done < <("$node_path" "$orbit_root/scripts/launch-llama.mjs" --print-null "$config_path")
elif command -v jq >/dev/null; then
  # Units rendered before ORBIT_NODE_PATH existed run without Node on PATH; an upgrade must not stop
  # them launching, so read the same fields with jq and apply the same checks.
  [[ -r "$config_path" ]] || { echo "Launch config is not readable: $config_path" >&2; exit 2; }
  executable="$(jq -er '.executable | select(type == "string" and startswith("/"))' "$config_path")" || exit 2
  working_directory="$(jq -er '.workingDirectory | select(type == "string" and startswith("/"))' "$config_path")" || exit 2
  [[ -x "$executable" ]] || { echo "llama.cpp executable is not executable: $executable" >&2; exit 2; }
  [[ -d "$working_directory" ]] || { echo "llama.cpp working directory does not exist" >&2; exit 2; }
  jq -e '.args | arrays | length > 0 and all(type == "string" and (test("[\u0000\r\n]") | not))' "$config_path" >/dev/null ||
    { echo "Launch config has no arguments or a malformed argument" >&2; exit 2; }
  argument_count="$(jq -r '.args | length' "$config_path")"
  launch_values+=("$argument_count" "$executable" "$working_directory")
  while IFS= read -r -d '' launch_value; do
    launch_values+=("$launch_value")
  done < <(jq -j '.args[] | . + "\u0000"' "$config_path")
else
  echo "Node.js or jq is required. Set ORBIT_NODE_PATH in the unit." >&2
  exit 2
fi
(( ${#launch_values[@]} >= 4 )) || { echo "Launch config validation failed; nothing was started." >&2; exit 2; }
argument_count="${launch_values[1]}"
[[ "$argument_count" =~ ^[0-9]+$ ]] && (( ${#launch_values[@]} == argument_count + 4 )) || { echo "Incomplete launch configuration; nothing was started." >&2; exit 2; }
cd "${launch_values[3]}"
exec "${launch_values[2]}" "${launch_values[@]:4}"
