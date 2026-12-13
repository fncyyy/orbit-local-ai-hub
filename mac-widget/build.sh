#!/bin/zsh
set -euo pipefail
cd "${0:A:h}"
source build-common.sh
mkdir -p build/Orbit\ Panel.app/Contents/MacOS build/module-cache
xcrun swiftc -O "${orbit_swift_flags[@]}" Sources/Telemetry.swift Sources/SessionFace.swift Sources/AppearanceControls.swift Sources/OrbitPanel.swift -o "build/Orbit Panel.app/Contents/MacOS/OrbitPanel" -framework AppKit -framework SwiftUI
cp Info.plist "build/Orbit Panel.app/Contents/Info.plist"
codesign --force --sign - "build/Orbit Panel.app"
codesign --verify --strict "build/Orbit Panel.app"
print "Built: $PWD/build/Orbit Panel.app"
