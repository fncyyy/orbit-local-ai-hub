# Orbit first-install audit follow-up

The original audit numbers are preserved below. The [desktop guide](desktop.md) covers the steps a new user takes. This checklist tracks what changed and where release work or hardware testing remains.

| # | What changed | Where to check |
|---|---|---|
| 1 | Mac installer and ZIP, Ubuntu desktop packages, bundled Node and built UI. Apple signing and notarization are still pending. | [Desktop build](../scripts/desktop-build.mjs) |
| 2 | Orbit selects and installs an upstream llama.cpp release automatically. | [Engine installer](../agent/managed-engine.mjs) |
| 3 | A clean profile opens the model chooser and goes directly to Chat after setup. | [First run](../app/local-setup.tsx) |
| 4 | Incomplete installs offer repair and verify the recovered engine and model. | [Setup manager](../agent/local-setup.mjs) |
| 5 | The starter catalog shows model sizes and recommends a fit for the computer. | [Starter models](../agent/starter-models.mjs) |
| 6 | Orbit supplies a default library. Users can browse folders or drop files into Models. | [Model import](../app/model-import.tsx) |
| 7 | Orbit picks launch settings for the hardware and can retry with reduced memory requirements. | [Setup manager](../agent/local-setup.mjs) |
| 8 | Generated Ubuntu user units handle working directories with spaces. | [Portability tests](../tests/setup-portability.test.mjs) |
| 9 | Setup walks through the engine, model and first reply. Application keys and benchmarks are optional. | [First run](../app/local-setup.tsx) |
| 10 | The model chooser handles downloads without requiring a repository ID or a file URL. | [First run](../app/local-setup.tsx) |
| 11 | Folder validation and scan diagnostics distinguish inaccessible folders from empty libraries. | [Model folders](../agent/model-folders.mjs) |
| 12 | The library groups split files and excludes projectors as standalone chat models. Custom companion files can still require selection. | [Library](../agent/model-library.mjs) |
| 13 | Three everyday choices replace launch flags by default. Detailed controls remain in Advanced mode. | [Inference](../app/everyday.tsx) |
| 14 | Primary actions reflect setup, model selection, launch or an already running chat. | [Dashboard](../app/command-center.tsx) |
| 15 | Managed launches handle port conflicts, memory pressure and failed model switches. | [Recovery tests](../tests/launch-recovery.test.mjs) |
| 16 | Running jobs resolve launch IDs to progress records across page changes. | [Active jobs](../agent/active-jobs.mjs) |
| 17 | Managed launches check model identity and require a streamed reply before reporting success. | [Launch jobs](../agent/launch-jobs.mjs) |
| 18 | Chat is a primary destination and opens after a successful setup. | [Navigation](../app/command-center.tsx) |
| 19 | Downloads show progress, retry temporary failures and resume where the server supports it. | [Recovery tests](../tests/model-downloads-recovery.test.mjs) |
| 20 | Local AI engine settings check for updates, test a new version and offer rollback. | [Engine controls](../app/local-setup.tsx) |
| 21 | Launch compatibility checks and preset migration handle changes in supported flags. | [Preset compatibility](../app/preset-compatibility.tsx) |
| 22–23 | ComfyUI installation and updates were excluded. | Deferred |
| 24 | Signed Orbit code updates support idle restart, backup and rollback. Online distribution still needs a publisher key and HTTPS feed. Native components require a new package. | [Update tests](../tests/desktop-update.test.mjs) |
| 25 | Desktop preferences control login, background operation, model preload and idle release. | [Desktop guide](desktop.md) |
| 26 | The desktop app opens its own local address and handles an occupied port. | [Launcher](../scripts/desktop/launch.mjs) |
| 27 | Hardware selection includes Apple Metal, CPU and compatible Linux CUDA or Vulkan builds. Physical NVIDIA and AMD testing remains open. | [Build selection](../agent/managed-engine.mjs) |
| 28 | Users can discover local servers and models, monitor a server or reuse its model with Orbit. | [Discovery](../agent/discovery.mjs) |
| 29 | Restore previews settings, remaps files, flags missing external models and can rebuild a managed installation. | [Migration tests](../tests/installation-migration.test.mjs) |
| 30 | Mac packages include the panel and session widget with local discovery. Widget registration on a separate signed installation still needs verification. | [Mac companion](desktop.md#mac-companion) |

## Verification on December 12, 2026

- All 451 automated tests passed with no skips. TypeScript, lint and formatting checks passed.
- The Apple Silicon Mac ran the packaged app with Metal. Checks included local chat, engine update and rollback, existing model discovery, backup restore, relaunch, idle unload and wake on a message.
- Ubuntu 24.04 ARM64 and emulated x64 containers ran the installed packages with CPU inference. Both answered before and after a relaunch. The generated systemd units passed parser checks. The containers did not exercise a graphical login or a live user service manager.
- Browser checks covered widths from 390 to 1440 pixels. Signed app update and rollback tests used local builds.
- Public distribution, Intel Mac hardware and physical Linux GPUs were outside the available test environment. Windows and fork selection were excluded from this pass.
