#!/usr/bin/env bash
set -euo pipefail
orbit_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node_path="${ORBIT_NODE_PATH:-$(command -v node || true)}"
config_path="${1:?Usage: launch-llama-from-config.sh /absolute/path/to/llama-launch.json}"
[[ $# -eq 1 ]] || { echo "Specify exactly one launch config path." >&2; exit 2; }
# Old units may only have jq on PATH. Validate the entire document before emitting any argv.
read_launch() {
  if [[ -n "$node_path" ]]; then
    "$node_path" "$orbit_root/scripts/launch-llama.mjs" --print-null "$config_path"
  elif [[ "$config_path" = /* ]]; then
    jq -sj '
      def clean: type == "string" and (test("[\\x00\\r\\n]") | not);
      def absolute: clean and startswith("/");
      select(length == 1) | .[0] |
      select((.executable | absolute) and (.workingDirectory | absolute) and
             (.args | type == "array" and length > 0 and all(.[]; clean))) |
      ((.args | length), .executable, .workingDirectory, .args[]) | tostring, "\u0000"
    ' "$config_path"
  fi
}
# A sentinel keeps the array defined on Bash 3.2 even if validation emits nothing.
launch_values=(sentinel)
while IFS= read -r -d '' launch_value; do
  launch_values+=("$launch_value")
done < <(read_launch)
(( ${#launch_values[@]} >= 4 )) || { echo "Launch config validation failed; nothing was started." >&2; exit 2; }
argument_count="${launch_values[1]}"
[[ "$argument_count" =~ ^[0-9]+$ ]] && (( ${#launch_values[@]} == argument_count + 4 )) || { echo "Incomplete launch configuration; nothing was started." >&2; exit 2; }
cd "${launch_values[3]}"
exec "${launch_values[2]}" "${launch_values[@]:4}"
