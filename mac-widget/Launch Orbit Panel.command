#!/bin/zsh
set -euo pipefail
cd "${0:A:h}"
if [[ ! -x "build/Orbit Panel.app/Contents/MacOS/OrbitPanel" ]]; then
  zsh build.sh
fi
open "build/Orbit Panel.app"
