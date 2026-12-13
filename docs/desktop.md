# Orbit desktop

Orbit opens its local dashboard in your default browser. The desktop packages include the production UI, agent and Node runtime. Initial model setup requires internet access for the engine and model downloads.

## Open and quit

- **macOS 14 or later** — Open the matching `.pkg` and follow Installer, or unzip the archive for your Mac and drag **Orbit.app** into Applications. Double-click **Orbit.app**. Choose **Open Orbit**, **Show Data Folder** or **Quit Orbit** from the Orbit menu bar icon. You can also click its Dock icon to reopen the dashboard.
- **Ubuntu Desktop** — Open the matching `.deb` with App Center and install it. Launch **Orbit** from Applications. Right-click its launcher and choose **Quit Orbit** to stop it.

Under **Settings → Orbit desktop**, **Launch when I sign in** starts Orbit quietly at login. It is off by default. **Keep Orbit running in the background** is on by default. Switch it off to quit automatically when the last tab closes and the app is idle. Orbit waits at least 15 seconds and checks for active work before stopping. A hidden tab still counts. A browser crash or a lost close event may leave Orbit running. Use **Quit Orbit** to stop it directly.

Opening Orbit again reuses the running instance. Quit Orbit before replacing the native installation. Disable launch at login before moving or removing the app.

Orbit listens on `127.0.0.1` and prefers port 9475. If that port is in use, Orbit selects another and opens the correct address automatically. Browser storage is separate for each address, so chat history or display preferences may differ when the port changes.

## Your first chat

1. Keep the recommended model or choose a smaller download. Select **Download and start chatting**. The download sizes shown are for the models. The engine is a separate download.
2. Orbit checks the files, chooses settings for the available hardware and tests a real reply. If loading fails it tries lower memory settings. You can close the tab during setup and reopen Orbit to see progress. After a cancellation, **Try again** reuses verified files and resumes a partial model download when the server allows it.
3. When Chat opens, send a message. Orbit can start your saved model again on demand. To switch, select **Choose a model** from the model menu in Chat. If you skipped setup, open **Models → Get a model**.

## Quick tour

When you first enter the workspace, a four-step tour points out Chat, Models, Inference and Settings. Use **Skip tour** or Escape to dismiss it. The browser remembers your choice. Choose **Settings → Quick tour** to replay it.

On smaller screens, use **Jump to section** at the top of Settings. The list includes the sections available in your current mode.

## Remote access

1. Install [Tailscale](https://tailscale.com/download) on the computer running Orbit and on your phone or other computer. Sign in with the same account on both devices.
2. On the host, open **Settings → Remote access** and choose **Enable Tailscale**. If prompted, enable HTTPS certificates in Tailscale and try again.
3. Choose **Copy link** and open the HTTPS address on your other device. You can chat, switch models and manage the host. Chat history stays in each browser.

Remote access starts off. Orbit checks the Tailscale login on every remote request. Other users and tagged devices cannot use this link. Your [Tailscale access rules](https://tailscale.com/docs/features/tailscale-serve) must also allow the connection. Orbit uses a free Serve port from 9475 to 9499 and leaves the llama.cpp bind address unchanged.

You can start, stop and restart configured services remotely. Add and remove custom service commands directly on the host.

Keep the host awake, connected to Tailscale and running Orbit. For unattended use, enable **Launch when I sign in** and **Keep Orbit running in the background**. Orbit remembers your choice on this host and reopens the link when it starts. To disconnect your devices, choose **Turn off remote access** on the host.

If Serve fails, choose a recovery option on the host.

- **Grant permission and retry** on Linux opens the system approval prompt and retries HTTPS. This makes the user running Orbit the [Tailscale operator](https://tailscale.com/docs/reference/tailscale-cli), replacing any previous operator. The permission persists after Orbit closes and allows managing Tailscale, including Serve and Funnel. If a desktop prompt is unavailable, copy the command from **Use a terminal instead**, run it on the host and choose **Retry HTTPS**.
- **Use Tailscale IP** opens a private HTTP link without an administrator grant. Orbit binds only to the host’s Tailscale IPv4 address and checks each connecting device with Tailscale. Traffic travels through the encrypted tunnel. Browsers may flag the HTTP address as insecure and restrict features such as notifications. The new address has separate browser storage, so earlier chats stay at the original address.

Orbit remembers the selected method. To switch back to HTTPS, turn remote access off and choose **Enable Tailscale** again. Turning off the link does not revoke the Linux operator permission. Installations already configured for [external network access](configuration.md#ubuntu-services) keep their existing access controls.

## Switch between this Mac and Linux

1. On Linux, open **Settings → Remote access** and copy the HTTPS link. Use Tailscale on both computers.
2. On the Mac, select **Link Linux Server…** from Orbit’s menu bar menu and paste the link. You can also open the Linux dashboard on the Mac and select **Pair with Mac** in Settings.
3. Review the address and choose **Link and Open**. Orbit checks that the address serves an Orbit dashboard on Linux, detects the active service and opens it in your default browser.

Use the computer menu in the dashboard or setup screen to switch. In the native Orbit menu, **This Mac** (⌘1) and **Linux** (⌘2) also work when the other computer is offline or running an older dashboard. The shortcuts apply when Orbit is the active app. **Manage Linux Link…** lets you change or unlink the server. An existing HTTPS widget connection is available as the initial Linux address.

Orbit remembers your selection. Switching opens the selected computer’s dashboard and directs the floating panel and widget to it. Existing browser tabs stay on their original host. Chat history, downloaded models, settings and running jobs remain separate. The Mac app does not copy data between machines or start or stop models when switching. macOS schedules the widget refresh. A direct HTTP Tailscale IP works in a browser but the Mac link requires HTTPS.

## Personalize Orbit

Open **Appearance** from the palette icon in the header or go to **Settings → Appearance**. Halo keeps your chat history alongside the conversation on larger screens. Paper opens history from the clock icon and gives the conversation more room. Choose **System** to follow your computer’s color scheme, or keep either theme in **Light** or **Dark** mode.

The accent, reading font, text size, chat width and welcome artwork are saved in this browser. **Reset defaults** returns to Halo and System without changing your chats or model.

## Choose how your model runs

During setup, **Alongside other apps** gives the model half the physical CPU cores, rounded down with a minimum of one. **Mainly for AI** uses all physical cores. Both prompt processing and replies use the same thread count. Change this choice in **Inference**.

Choose **Short chats** (2,048 tokens), **Balanced** (4,096) or **Long chats** (16,384). Orbit can shorten a preset to fit your model or memory budget. **Custom** requests an exact context size, including the prompt, chat history and reply. Review the warnings before starting a large context.

The default 8-bit conversation cache stores both keys and values in Q8_0 when supported. Choose 16-bit for higher precision. This affects working memory and leaves the model file alone. Orbit enables Flash Attention when supported, uses one slot and sets batch and micro-batch sizes to 1,024 and 512. A recovery attempt can use smaller batches and the 16-bit cache. **Settings → Advanced mode** reveals detailed launch controls, services and benchmarks.

In **Inference → Advanced settings**, choose the llama.cpp port and bind address. **This computer only** keeps the model local. A network interface or **All interfaces** can give other devices direct access to llama.cpp without an Orbit app key. Orbit checks the port before restarting and remembers a changed port after a successful launch.

The eight **Sampling** sliders update the generated command and saved model presets. Chat uses the model’s launch temperature unless you override it in Chat settings. **Use model default** clears the override. Orbit leaves reply length up to the model and its context window.

Under **Settings → When to load your model**, choose whether Orbit should preload your last model. If the engine supports it, **Release memory after inactivity** unloads an idle model. The next message may take a little longer while the model reloads.

## Use an existing model

Choose **Use an existing installation** during setup, or go to **Settings → Existing installation** and select **Find models**. **Monitor only** leaves the running server in your control. **Let Orbit manage it** starts a separate engine using the same model file. The original process stays running and can still use memory. If the search misses a file, open **Models** to import it.

## Move to another computer

On the original computer, choose **Settings → Backup → Download backup**. Keep the file private because it can contain local paths and benchmark prompts. Export chats separately and keep copies of any models you imported yourself.

On the destination, open **Settings → Backup → Preview restore** and select the backup. Review which settings will be replaced and check for missing files. Where offered, choose to reinstall the engine and adapt the launch settings to the new computer. **Restore and start chatting** downloads missing starter models and tests a reply. External model files, app keys and run history are outside the backup.

## Update llama.cpp

Open **Settings → Local AI engine**. **Check for updates** checks the available release. **Update engine** downloads the latest compatible build if needed and checks that the current model can reply. Orbit keeps the previous launch settings if this fails. After a successful upgrade, **Restore** switches back to the previous version. These controls apply to engines installed by Orbit. Existing external installations keep their own update process.

## Update Orbit

Open **Settings → Orbit desktop** on the computer to update. The Mac menu’s **Mac App Updates…** always opens the local Mac settings. Check the hostname, operating system and version. Select **Check for updates**, then **Update when idle** to download, verify and schedule the update. Each computer updates independently. **Cancel restart** keeps the verified update for later.

The published packages include the signed GitHub feed starting with 0.3.0. If you have 0.2.0, install the new package once on each computer to get the native Mac switcher and online updates. Source installs still use the separate **Settings → Updates** workflow.

For an offline update, expand **Install a signed update from disk**, open the updates folder and place both files from the publisher there. Choose **Verify update**, then **Restart when idle**. You can cancel a scheduled restart while Orbit is waiting.

Orbit checks an Ed25519 signature, version, byte count and SHA-256 digest before staging an update. Once idle, Orbit stops the agent, takes a private backup of the configuration, model launch records and SQLite files under `updates/backup-*`, and starts the new code. Startup runs configuration and database migrations. Orbit checks the dashboard and health API before accepting the new version. If the restart fails, it restores the prior data and code. To revert a working update, choose **Return to** in the same section. This changes the application version and keeps current data.

These updates cover the dashboard, agent and server runtime scripts. Use a new native installer to upgrade Node, the app launcher or the Mac widget or floating panel.

## Mac widget and floating panel

Choose **Widget Settings…** in Orbit’s menu bar menu to preview the session widget, change its appearance or pair a server. **Show Floating Panel** opens a draggable panel in the same app. The menu also lets you hide, pin and export the panel. Hiding it stops polling. Quitting Orbit closes the panel.

On the desktop, right-click and choose **Edit Widgets**, search for **Orbit** and add **Orbit Session**. If upgrading from the standalone Orbit Widgets app, replace its old desktop widget with the one listed under Orbit. macOS controls refresh timing.

Both views share a connection and appearance. Without a saved server, Orbit follows its local desktop port. For Linux, use the [computer switcher](#switch-between-this-mac-and-linux). For a custom widget connection, enter the HTTPS address and inference service ID in **Widget Settings…** and choose **Save connection**. Links carry no passwords or access tokens. See the [widget guide](../mac-widget/README.md) for supported authentication.

## User data

| System | Profile folder                                                    |
| ------ | ----------------------------------------------------------------- |
| macOS  | `~/Library/Application Support/Orbit`                             |
| Ubuntu | `~/.local/share/orbit`, or `$XDG_DATA_HOME/orbit` when configured |

The app creates a private profile on first launch. Replacing the application leaves the profile in place. The profile includes configuration, databases, engine downloads and models. Keep it private. If startup fails, look for `desktop-error.log` in that folder. Existing configuration is preserved even if it cannot be parsed.

## Build from source

Run `npm ci` in the project directory first. Packaging needs `curl`, `tar` and internet access on the first build for each target. The build checks the downloaded Node archive against a pinned SHA-256 digest and caches it in `out/desktop/cache`.

- On a Mac with Xcode Command Line Tools, `npm run desktop:build` produces `out/desktop/Orbit.app`, `out/desktop/Orbit-macOS-<arch>.pkg` and `out/desktop/Orbit-macOS-<arch>.zip` for the local architecture. Pass `-- --darwin-x64` or `-- --darwin-arm64` to target the other Mac architecture. By default the apps are ad-hoc signed, the installer is unsigned and there is no Apple notarization. macOS may block a downloaded copy.
- On Linux, `npm run desktop:build` produces `out/desktop/Orbit-linux-<arch>.deb`. From either host, `npm run desktop:build -- --linux-x64` or `npm run desktop:build -- --linux-arm64` selects the corresponding Ubuntu target.

After building the UI, `node --test tests/desktop*.test.mjs` exercises the launcher, login preferences, signed restart and recovery with isolated profiles. `node scripts/desktop/smoke.mjs` runs the built ZIP on Mac or the installed Debian package on Linux. The disposable Ubuntu CI job also installs user services, runs `systemd-analyze --user verify` and checks the real local UI and backend.

### Release configuration

The build emits `out/desktop/updates/Orbit-update.json` and `Orbit-<version>.tar.gz` for offline use or an HTTPS directory. Increase the numeric three-part package version for each new release. For local builds, a new private development key is created once in `out/.orbit-dev-update-key.pem` with owner-only permissions. Keep it private. Distribute only the installer, ZIP or update pair. Deleting the key breaks trust between subsequent development builds.

Set these environment variables on a dedicated release machine before building.

| Variable                   | Purpose                                                                                                                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ORBIT_UPDATE_KEY`         | Path to the publisher's private Ed25519 PEM file. Reuse this identity for the release line. Only its public key enters the app.                                                                |
| `ORBIT_UPDATE_FEED`        | HTTPS directory ending in `/`. Custom feeds must serve both files directly. The official GitHub feed supports restricted asset redirects. Requires an explicit publisher key.                                                     |
| `ORBIT_MAC_IDENTITY`       | Developer ID Application identity for the Node runtime, WidgetKit extension and host app. Enables hardened runtime and timestamped signatures. Requires an explicit publisher key. |
| `ORBIT_INSTALLER_IDENTITY` | Developer ID Installer identity for the Mac package.                                                                                                                                           |
| `ORBIT_NOTARY_PROFILE`     | Optional Xcode notarytool keychain profile. With both Apple identities supplied, this submits the app and package to Apple, waits, staples and validates the tickets.                          |

For official releases set `ORBIT_UPDATE_FEED=https://github.com/fncyyy/orbit-local-ai-hub/releases/latest/download/` and reuse the publisher key on every target. Upload `Orbit-update.json` and the matching `Orbit-<version>.tar.gz` from one build, plus all installers, to a release tagged `v<version>`. Publish the release as latest after verifying the assets. The signed update contains the shared runtime code for all platforms.

The build does not upload releases to a feed. Distributing through Apple notarization requires signing identities and a configured notary profile. Test new signing and entitlement arrangements on a separate Mac before distributing them.
