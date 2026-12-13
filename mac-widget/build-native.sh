#!/bin/zsh
set -euo pipefail
cd "${0:A:h}"
source build-common.sh
widget_app="build/Orbit Widgets.app"
widget_extension="$widget_app/Contents/PlugIns/Orbit Session.appex"
mkdir -p "$widget_app/Contents/MacOS" "$widget_extension/Contents/MacOS" build/module-cache
# macOS must enter through Foundation's extension bootstrap before invoking the
# Swift @main widget bundle. Entering Swift main directly crashes ExtensionMain.
xcrun swiftc -O "${orbit_swift_flags[@]}" -application-extension Sources/Telemetry.swift Sources/SessionFace.swift Native/Session.swift Native/Widget.swift -o "$widget_extension/Contents/MacOS/OrbitSession" -framework SwiftUI -framework WidgetKit -Xlinker -e -Xlinker _NSExtensionMain
xcrun swiftc -O "${orbit_swift_flags[@]}" Sources/Telemetry.swift Sources/SessionFace.swift Native/Session.swift Sources/AppearanceControls.swift Native/Host.swift -o "$widget_app/Contents/MacOS/OrbitWidgets" -framework AppKit -framework SwiftUI -framework WidgetKit
cp Native/Host.plist "$widget_app/Contents/Info.plist"
cp Native/Widget.plist "$widget_extension/Contents/Info.plist"
codesign --force --sign - --entitlements Native/Widget.entitlements "$widget_extension"
codesign --force --sign - "$widget_app"
codesign --verify --deep --strict "$widget_app"
print "Built native widget app: $PWD/$widget_app"
