#!/bin/zsh
set -euo pipefail
cd "${0:A:h}"
zsh build-native.sh
orbit_install_dir="${ORBIT_WIDGET_INSTALL_DIR:-$HOME/Applications}"
mkdir -p "$orbit_install_dir"
ditto "build/Orbit Widgets.app" "$orbit_install_dir/Orbit Widgets.app"
pluginkit -a "$orbit_install_dir/Orbit Widgets.app/Contents/PlugIns/Orbit Session.appex"
open "$orbit_install_dir/Orbit Widgets.app"
