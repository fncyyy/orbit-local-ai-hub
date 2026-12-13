#!/bin/zsh
set -euo pipefail
cd "${0:A:h}"
source build-common.sh
if ! command -v node >/dev/null; then
  print -u2 "Widget integration tests require Node.js."
  exit 1
fi
xcrun swiftc "${orbit_swift_flags[@]}" Sources/Telemetry.swift Tests/TelemetryTests.swift -o build/telemetry-tests
build/telemetry-tests
xcrun swiftc "${orbit_swift_flags[@]}" Sources/Telemetry.swift ../scripts/desktop/Dashboard.swift Tests/DashboardTests.swift -o build/dashboard-tests
build/dashboard-tests
xcrun swiftc "${orbit_swift_flags[@]}" -D ORBIT_TESTING Sources/Telemetry.swift Sources/SessionFace.swift Sources/AppearanceControls.swift Sources/OrbitPanel.swift Tests/StoreTests.swift -o build/store-tests -framework AppKit -framework SwiftUI
xcrun swiftc "${orbit_swift_flags[@]}" -D ORBIT_TESTING Sources/Telemetry.swift Sources/SessionFace.swift Native/Session.swift Sources/AppearanceControls.swift Native/Host.swift Tests/NativeTests.swift -o build/native-tests -framework AppKit -framework SwiftUI -framework WidgetKit
xcrun swiftc "${orbit_swift_flags[@]}" Sources/Telemetry.swift Tests/PreferencesProbe.swift -o build/preferences-writer

fixture_ready="$(mktemp "$PWD/build/widget-fixture.XXXXXX")"
test_domain="local.orbit.widget-tests.shared.$(uuidgen)"
cleanup() {
  if [[ -n "${fixture_pid:-}" ]]; then
    kill "$fixture_pid" 2>/dev/null || true
    wait "$fixture_pid" 2>/dev/null || true
  fi
  build/preferences-writer clear "$test_domain" "${ORBIT_WIDGET_TEST_URL:-http://127.0.0.1:9472}" fixture-inference
  rm -f "$fixture_ready"
}
trap cleanup EXIT
node Tests/fixture.mjs "$fixture_ready" &
fixture_pid=$!
for attempt in {1..100}; do
  [[ -s "$fixture_ready" ]] && break
  kill -0 "$fixture_pid" 2>/dev/null || { print -u2 "Widget fixture failed to start"; exit 1; }
  sleep 0.05
done
[[ -s "$fixture_ready" ]] || { print -u2 "Widget fixture did not become ready"; exit 1; }
export ORBIT_WIDGET_TEST_URL="$(< "$fixture_ready")"
build/store-tests
build/native-tests

# Sign an independent reader with the same sandbox entitlements as the actual
# extension, targeting a disposable domain. No existing app/settings are touched.
reader_app="build/Preferences Reader.app"
mkdir -p "$reader_app/Contents/MacOS"
cp build/preferences-writer "$reader_app/Contents/MacOS/PreferencesReader"
cp Tests/PreferencesProbe.plist "$reader_app/Contents/Info.plist"
cp Native/Widget.entitlements build/preferences-reader.entitlements
/usr/libexec/PlistBuddy -c "Set :com.apple.security.temporary-exception.shared-preference.read-only:0 $test_domain" build/preferences-reader.entitlements
codesign --force --sign - --entitlements build/preferences-reader.entitlements "$reader_app"
build/preferences-writer write "$test_domain" "$ORBIT_WIDGET_TEST_URL" fixture-inference
"$reader_app/Contents/MacOS/PreferencesReader" read "$test_domain" "$ORBIT_WIDGET_TEST_URL" fixture-inference
