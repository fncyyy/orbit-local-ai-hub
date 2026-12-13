# Orbit for macOS

Orbit.app includes the Orbit Session desktop widget, widget settings and a floating panel. They show the model, generation and prompt processing speeds, context usage and available tokens. Missing readings show an em dash.

## Included with Orbit desktop

Open **Widget Settings…** or **Show Floating Panel** from Orbit’s menu bar icon. Add **Orbit Session** under **Orbit** in the macOS widget gallery. Both views use one connection and appearance. A saved Orbit Widgets connection takes priority over automatic local discovery. Previously saved standalone panel settings stay with that app.

To link a Linux dashboard, use **Link Linux Server…** in Orbit’s menu bar and choose **Link and Open**. Choose **This Mac** or **Linux** to switch the dashboard and both telemetry views. See [switching computers](../docs/desktop.md#switch-between-this-mac-and-linux). For the integrated app, follow the [desktop build instructions](../docs/desktop.md#build-from-source). The standalone builds below remain available for independent development and testing.

## Requirements for building from source

- macOS 14 or newer, on Apple Silicon or Intel.
- Apple's Command Line Tools (`xcode-select --install`) or Xcode, including a
  macOS 14 or newer SDK. No third-party Swift packages are required.
- A running Orbit backend. Its base URL must use HTTPS for remote connections;
  HTTP is supported for `localhost`, `127.0.0.1`, and `::1`.
- Node.js for the integration tests only.

For local development, the backend usually runs at `http://127.0.0.1:9472`.
Use the backend URL, rather than the frontend's Vite port. For a remote machine,
use its HTTPS Orbit URL, including its port if needed. Tailscale is optional;
when using Tailscale Serve identity authentication, connect Tailscale and use
the Serve HTTPS URL. Direct HTTP Basic authentication and bearer tokens are
not supported by these apps. Keep Orbit private or configure the deployment's
access control before enabling service management.

The inference service ID defaults to `llama-cpp`. Set it to the `id` of the
managed inference service in your backend's configuration (`GET /api/services`
also lists IDs). The backend's configured inference service supplies the model
telemetry. When Orbit reports a different active service, the widget hides
its measurements and disables controls until the IDs match.

## Match the Orbit theme

In Orbit’s **Appearance** controls on a Mac, select **Preview on Mac widget**.
Orbit previews the browser’s Halo or Paper theme, System/Light/Dark
mode, accent and artwork. Choose **Apply** to save for both Mac surfaces or
**Revert** to discard. The link only carries those four choices. Repeat this
step after changing the browser theme. System mode follows macOS automatically.
The desktop may use its own tint when macOS renders widgets in monochrome.

You can also edit these choices directly in **Widget Settings…**. The preview shows labeled sample readings until you
connect. Choose **Show sample** to preview the layout while your model is
stopped or unavailable. Live readings show when the widget updated, the generation and prompt
rates in tokens per second, and how much of the context window is in use.
“Last generation” means Orbit retained the last measured rate between samples.

## Standalone widget development

From the repository root:

```sh
zsh mac-widget/build-native.sh
open "mac-widget/build/Orbit Widgets.app"
```

In the companion window, enter your **Orbit base URL** and **Inference service
ID**, then choose **Save connection**. A new installation only connects after a local Orbit desktop endpoint is discovered or a valid connection is saved. The widget and companion
read the same saved connection. Saving updates the preview and requests a
widget refresh. Stop and Restart become available when telemetry confirms the
selected service is managed and running; these buttons control that model
process through Orbit's existing management endpoints.

To install the locally built app into `~/Applications`, double-click
`Install Native Widget.command`. Installation replaces an existing app of the
same name in the selected directory; build and test commands only write to
`mac-widget/build/`. You can choose another installation directory:

```sh
ORBIT_WIDGET_INSTALL_DIR="$HOME/Applications/Orbit" zsh "mac-widget/Install Native Widget.command"
```

After installation, right-click the desktop → **Edit Widgets** → search
**Orbit Widgets** → add **Orbit Session** in its medium wide size. Reopen the
gallery if its app list has not refreshed. Clicking the widget opens the
companion app and requests a fresh measurement.

The companion preview polls every ten seconds while its window is visible.
Polling pauses when hidden, minimized, closed, or fully covered, and resumes
with a fresh reading when visible. The desktop widget requests updates every
five minutes; macOS controls the actual schedule. Preview polling does not
repeatedly request desktop widget reloads. Use **Refresh widget** for an
explicit reload request.

### Local signing and shared settings

The build scripts create ad-hoc signed apps for local use. The companion writes
separate connection and appearance values to the `local.orbit.widgets` preferences domain. The
sandboxed widget has outbound network access and a **read-only**
`com.apple.security.temporary-exception.shared-preference.read-only` entitlement
for that exact domain. This avoids depending on an App Group and developer-team
signing. URL and service ID are saved together; no credentials are
stored. The focused tests verify that a separately signed sandbox process can
read the saved connection and appearance and cannot read an unrelated preferences domain.

Apple documents this mechanism in [Shared Preference Domain Temporary
Exceptions](https://developer.apple.com/library/archive/documentation/Miscellaneous/Reference/EntitlementKeyReference/Chapters/AppSandboxTemporaryExceptionEntitlements.html).
These builds are not notarized or prepared for App Store distribution. A
distributor should use their own signing identities and an App Group, or meet
Apple's requirements for the temporary entitlement. If you change the
companion bundle ID or preferences domain, update `WidgetPreferences.domain`
and the widget entitlement together.

## Standalone panel development

```sh
zsh mac-widget/build.sh
open "mac-widget/build/Orbit Panel.app"
```

Or double-click `Launch Orbit Panel.command`. The CPU icon in the menu bar
provides **Connection…**, where you can set the URL and inference service ID,
show or hide the panel, keep it above windows, open Orbit, export an image, or
quit. Existing saved URLs and panel positions are preserved. Without a saved or discovered endpoint the panel defaults to `http://127.0.0.1:9472`; the floating panel's
connection is independent from the WidgetKit app's connection.

Drag the panel by its background or model name. It has no Dock icon and joins
desktop Spaces. Generation and context refresh every two seconds. Prompt
processing is the latest positive measurement from the current process's
output or systemd journal, checked every ten seconds. Hover a speed for its measurement timestamp.
Sampling does not run prompts or start a model. Stop and Restart are disabled
when the service is unmanaged, offline, or stopped, and show backend errors
when active work prevents an operation.

The panel does not appear in the WidgetKit gallery and does not start at login.
To enable launch at login, add the built app in **System Settings → General →
Login Items**. For a layout capture, launch its executable with
`ORBIT_PANEL_CAPTURE=/absolute/path/panel.png`; it exports its own view after
five seconds.

## Architecture and verification

Builds target the current Mac's architecture automatically. To compile for
another Mac, prefix either build command with `ORBIT_ARCH=arm64` or
`ORBIT_ARCH=x86_64`. Each invocation replaces that app's build output with a
single-architecture binary; these scripts do not generate universal binaries.

```sh
zsh mac-widget/test.sh
```

Tests start and stop their own loopback fixture on an available port, use
disposable preferences domains, and cover telemetry, connection validation and
persistence, configurable service routes, busy/error handling, offline state,
and the sandboxed shared-preferences mechanism. They never contact a configured
remote endpoint or control a real model, and they do not install or replace apps.

The extension uses Foundation's normal `_NSExtensionMain` bootstrap, remains
sandboxed, and both app builds run `codesign --verify`. Widget scheduling and
gallery availability are still controlled by macOS; command-line tests do not
prove a desktop timeline refresh on every macOS release.
