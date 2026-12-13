#!/bin/zsh
# Sourced by the build and test entry points. These are macOS apps, not web tools.
if [[ "$(uname -s)" != Darwin ]]; then
  print -u2 "Orbit macOS apps require macOS 14 or newer."
  exit 1
fi
if ! xcrun --find swiftc >/dev/null 2>&1; then
  print -u2 "Install Apple's Command Line Tools with: xcode-select --install"
  exit 1
fi
if [[ "$(sw_vers -productVersion | cut -d. -f1)" -lt 14 ]]; then
  print -u2 "Orbit macOS apps require macOS 14 or newer."
  exit 1
fi
if [[ "$(xcrun --sdk macosx --show-sdk-version | cut -d. -f1)" -lt 14 ]]; then
  print -u2 "Update Apple's Command Line Tools or Xcode to include a macOS 14 or newer SDK."
  exit 1
fi
orbit_arch="${ORBIT_ARCH:-$(uname -m)}"
if [[ "$orbit_arch" != arm64 && "$orbit_arch" != x86_64 ]]; then
  print -u2 "ORBIT_ARCH must be arm64 or x86_64."
  exit 1
fi
orbit_swift_flags=(-target "$orbit_arch-apple-macos14.0" -sdk "$(xcrun --sdk macosx --show-sdk-path)" -module-cache-path build/module-cache)
mkdir -p build/module-cache
