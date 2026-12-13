# Orbit — Local AI Command Center

A local-first workspace for running llama.cpp models, watching real host telemetry,
chatting, connecting applications through an OpenAI-compatible gateway, and comparing
measured benchmark results. Your models, credentials, and results stay on your machines.
Licensed under [MIT](LICENSE).

For release checks and a clean source export, see [publishing.md](docs/publishing.md).

![Orbit — Local AI Command Center](public/og.png)

## Start chatting on a Mac or Ubuntu desktop

Open **Orbit.app** on macOS, or install the Ubuntu desktop package and open **Orbit**.
Choose **Download and start chatting** to use the recommended model. Orbit downloads
llama.cpp and the model, checks the files, configures the engine and tests a reply
before opening Chat. This requires an internet connection the first time.
The desktop app includes Node and manages the engine directly.

Use **Settings → Local AI engine** to change models, check for updates, update
llama.cpp or restore the previous build. See the [desktop guide](docs/desktop.md)
for package formats, local build instructions and current signing limitations.

## Requirements for running from source

- **Node.js 22.13 or newer and npm.** Node 22 and 24 are checked in CI; use `npm ci`
  with the committed lockfile. npm is the supported package manager.
- **Ubuntu/Linux with systemd user services** for the optional systemd deployment below.
  Install a compatible `llama-server` separately and supply its absolute path.
  NVIDIA telemetry needs the driver’s `nvidia-smi`; missing readings stay unavailable.
- Local chat and development also run on macOS. Full Linux process/journal
  management is unavailable there. The optional [macOS widget](mac-widget/README.md)
  needs macOS 14+, Command Line Tools, and a macOS 14+ SDK; Intel and Apple Silicon
  source builds are supported.

## Run locally

From this checkout:

```bash
npm ci
npm run dev
```

Open **http://127.0.0.1:5191**. This starts the UI and a loopback backend together.
The first run uses an isolated `data/dev/` profile with no model services or remote
endpoints. It opens model setup. Choose **Explore Orbit first** to skip the download.
The profile is separate from installed credentials and benchmark archives.

Ports and configuration are explicit:

```bash
npm run dev -- --ui-port 5192 --backend-port 9473
# Opt into a configured host after setting it up below:
npm run dev -- --config "$PWD/orbit.config.json"
```

To work against an already-running backend through a loopback SSH tunnel, start
only the UI: `ORBIT_DEV_BACKEND=http://127.0.0.1:19472 npm run dev:ui -- --port 5191`.
The proxy accepts loopback HTTP targets only. `npm run agent` starts just the backend;
`npm run build` / `npm start` build and serve just the production UI.

## Optional manual setup for an existing llama.cpp installation

The setup command writes private `orbit.config.json` and `data/llama-launch.json`
with your paths. It does not start, stop, or restart any service.

```bash
npm run setup -- \
  --executable "/opt/llama.cpp/build/bin/llama-server" \
  --model-dir "$HOME/models"
```

Supply an existing executable and model directory. Repeat `--model-dir` for more
folders; optionally use `--model "/absolute/path/model.gguf"`. Model selection and
launch settings remain editable in **Models → Inference** after installation.
`npm run setup -- --help` lists configuration paths, ports, bind addresses, working
directory, data directory, and user unit name. Existing JSON and units are preserved.
Edit your private files to change an existing installation; migration of a legacy
process configuration requires `--upgrade`, which makes a private backup.

`orbit.config.example.json` is a template/reference, with a placeholder launch path.
Use the setup command to generate actual absolute paths. The configurable launcher
uses a shell-free argument array. See [configuration.md](docs/configuration.md) for
configuration fields, environment variables, authentication, and backup details.

## Optional Ubuntu systemd deployment

Run this as the normal user who should own the models and services:

```bash
bash scripts/install-ubuntu-user.sh \
  --executable "/opt/llama.cpp/build/bin/llama-server" \
  --model-dir "$HOME/models"
```

The installer uses `npm ci`, builds the UI, renders all three user units, and starts
only `orbit-ui` and `orbit-backend`. The inference unit is installed but **not enabled
or started**. Open **http://127.0.0.1:9472** on that host, select a model, inspect its
configuration, run preflight, and launch it from Inference when ready. It defaults
llama.cpp to loopback port 8080 and the production UI to loopback port 3000.

For private remote access, install/connect Tailscale first and add
`--tailscale-port 8443` to the installer command. It enables identity enforcement and
sets up that HTTPS Serve port; other Serve ports are left alone. Use the printed
Tailscale URL in browsers, API clients, and the macOS widget. Orbit’s internal ports
remain bound to loopback. Do not expose these ports with a public reverse proxy.

To enable persistence after logout, run `sudo loginctl enable-linger "$USER"`.
An optional root wrapper handles linger and delegates to the same user installer:
`sudo bash scripts/install-ubuntu.sh "$USER" --root "$PWD" [installer options]`.
Node/npm must be installed for that user; supply `ORBIT_NODE_PATH` / `ORBIT_NPM_PATH`
when they are outside the installer’s PATH.

```bash
systemctl --user status orbit-ui orbit-backend orbit-llama-cpp
curl http://127.0.0.1:9472/api/health
tailscale serve status # if configured
```

Rerunning installation preserves config and differing units and never restarts
active services. `--replace-units` explicitly backs up/replaces differing units.
Apply an updated UI/backend at a suitable time with
`systemctl --user restart orbit-ui orbit-backend`. Existing system-level Orbit
services require a planned manual migration; the installer refuses to replace them.
Migration/adoption helpers are described in [configuration.md](docs/configuration.md).

## Request protection

All backend requests require an allowed `Host`. Loopback, `ORBIT_HOST`, the machine
hostname, Tailscale IPs and `*.ts.net` names are accepted. Add trusted custom names
with `ORBIT_ALLOWED_HOSTS=orbit.example.com,192.168.1.20`; missing/disallowed hosts
receive status 421. Installed Tailscale mode requires identity headers supplied by
Serve. Optional direct-tailnet mode uses Basic auth.

Admin mutations validate Origin and Fetch Metadata when supplied and require JSON
for nonempty parsed bodies. Native clients may omit browser metadata. `/v1` uses
separate application bearer keys. See [architecture.md](docs/architecture.md) for the
boundary and [configuration.md](docs/configuration.md) for supported deployment modes.

## Connect applications through Orbit

In **Settings → Inference gateway**, create a separate app key for each client and
copy it when shown; it cannot be retrieved later. Use the Orbit URL with `/v1`
as the OpenAI-compatible base URL and `current` as the model, or capture an explicit
alias such as `fast`, `quality`, or `vision` from a launch configuration/preset.
The alias preserves that configuration until you explicitly replace it.

The gateway supports `GET /v1/models`, `POST /v1/chat/completions`, and
`POST /v1/embeddings`. Chat includes streaming and tool/image payloads supported
by your loaded llama.cpp model. Embeddings require a compatible model launched
with `--embedding` / `--embeddings`; enable **Embeddings** in Inference and check
installed flag support with preflight before launching. Some llama.cpp builds
restrict that launch to embeddings only. It is
not an implementation of every OpenAI API. Keys authorize gateway requests only;
administrative endpoints retain the existing Tailscale/Basic authentication.

Matching requests run concurrently up to the verified launch’s `--parallel` /
`-np` slot count, with up to 16 waiting. Missing, automatic, or unverified slot
counts fall back to one. **Parallel slots** in Inference accepts 1–8; the context
window is split between slots. No extra telemetry polling is used to detect slots.
Queue timeout is 120 seconds;
the active deadline is 600 seconds (model loading may take five minutes). Matching
models are reused without restart. Switching validates files and installed flags,
waits for all active inference, and restores a verified prior configuration on failure.
A switch at the queue head blocks later requests, including matching ones, until
active requests drain. Cancelling a request retains its slot until cleanup settles.
Background GPU jobs remain exclusive; matching gateway requests share one foreground
lease. Per-app limits count queued and running chat and embedding requests together.
Benchmarks/tuning/shootouts are coordinated with this queue. Clients using raw
port 1234 bypass the queue; migrate them to Orbit for fully coordinated switching.
Do not disable `/slots` if you want safe switching. Cancelled loading transitions
finish verification/rollback before another request can acquire the GPU.

Gateway history stores metadata and reported token usage only, never prompts,
answers, tool arguments, embedding inputs/vectors, or raw keys. Embeddings record
reported prompt tokens and zero completion tokens; absent usage remains unmeasured. The private
0600 `data/gateway-private.json` registry is deliberately excluded from standard
settings backups; preserve it separately if migrating this installation. Set
`ORBIT_GATEWAY_STATE` to override its path. Keys can be revoked in Settings.

`node scripts/verify-gateway.mjs` on Ubuntu exercises the healthy current model,
chat streaming (or embeddings when that launch enables them), aliases, and queue
without restarting the model; its temporary key is
revoked and mapping removed. It refuses to start a stopped model.

## Included product surfaces

- Live system and inference dashboard with persistent start/stop state
- Stable OpenAI-compatible gateway with safe alias loading, a bounded FIFO queue, per-app keys, and metadata-only usage history
- Searchable model library, model metadata, presets, and benchmark history
- llama.cpp launch configuration with a generated command and metadata-based GPU memory planning
- Generic service manager, groups/stacks, health states, and custom-service form
- Session-styled text chat with durable browser history, streaming Markdown/code, edit/resend, regenerate, cancellation, reasoning and measured usage; search, pin, Markdown export and JSON export/import of chats
- Command palette (⌘K / Ctrl+K) for pages, server controls, recent chats and preferences; a live tab title showing model, speed or the active job
- Running-jobs tray in the header with live progress, elapsed time, open and two-step cancel for launches, downloads, benchmarks, shootouts, tuning, checks and judging (`GET /api/jobs`, metadata only)
- Stacked notifications that pause on hover, with actions such as View results, View logs and Undo for deleted chats
- Keyboard shortcuts (`g` then a letter to switch pages, `/` search, `c` new chat, `j` jobs, `Esc` stops a reply, `?` lists them all)
- Shareable links to a model (`#models/<path>`), a saved run (`#results/<id>`), a chat in this browser (`#playground/<id>`) and Health history (`#settings/health`)
- Model library sorting (recently launched, modified, size, best score), a recently launched strip, and a fit hint including weights, planned KV cache and compute allowance when supported GGUF metadata is available
- Presets chosen in Models open in Inference with a list of what they change and an Undo
- Searchable logs with level filtering, error/warning highlighting, follow mode and copying the last 200 lines
- Overview sparklines for GPU memory and temperature, CPU and host memory; a selectable live refresh rate (1–10s, slower while hidden); header alerts for full disks, hot GPUs and memory pressure
- Settings resource history with seven days of one-minute host samples, range selection, min/average/max buckets and explicit observation gaps
- Optional ntfy and webhook notifications for host transitions, failed launches/switches, sustained GPU heat and background job outcomes
- Saved system prompts, a context-usage meter with warnings, and "Save as check" to turn a chat reply into a personal regression check
- Copyable client snippets for curl, Python, JavaScript, environment variables, Continue and Open WebUI
- Filters and sort choices are remembered per browser; confirmations and text prompts use one consistent in-app dialog
- Opt-in desktop notifications (bell in the header) when launches, downloads, benchmarks, shootouts, tuning or judging finish while Orbit is in the background
- Foreground GPU priority with background benchmark/tuning checkpoints and exact configuration restoration
- Per-app default aliases and queued-plus-running request limits
- Compatibility doctor for real text, streaming, JSON-schema and structured tool-call probes (no tools executed)
- Personal regression packs with deterministic expectations, immutable config fingerprints and retained reports
- Opt-in native idle sleep/reload without dashboard polling waking the model
- Benchmark suites, run progress, raw-run navigation, and pairwise model judging of saved benchmark runs or completed shootout candidates
- Model shootouts that run one frozen suite on 2–4 GGUF models with shared text-only launch settings, paired answers, measured timings, and verified restoration of the original llama.cpp configuration
- Capability, strengths/weaknesses, and long-generation stability comparisons
- Local provider and privacy settings, plus a documented Codex subscription boundary

From **Results → Compare two saved runs** (or a shootout's **Compare to A**),
choose **Judge with a model…**, a gateway alias or `current`, and an editable rubric.
A different model/launch configuration requires explicit switch confirmation;
Orbit restores the verified original stack/configuration after completion or cancellation.
Judging uses the GPU scheduler and checked-completion path, yields to foreground
requests between passes, and asks twice per identical recorded prompt with answer
order swapped. Disagreement counts as a tie and is also reported as inconsistent;
invalid or truncated verdicts are errors, excluded from win/tie/loss totals.
Judge results are model opinions, kept separate from deterministic scores and raw runs.
The private state retains the latest 20 finished judge jobs with pass provenance
and raw visible verdicts (32,000-character recording limit); each job allows
1–100 prompt pairs and at most 8 MiB of saved inputs. Interrupted jobs retain their
passes and attempt baseline restoration on restart; rerun them for a complete opinion.

The Ubuntu backend persists private state and minute resource history in SQLite (`data/orbit-state.sqlite` by default, derived from `ORBIT_STATE` by replacing its extension with `.sqlite`). Each new run records a suite fingerprint and scoring version; a shootout keeps the exact suite snapshot while running and links every candidate to its saved run. Node.js 22.13 or newer is required. Existing state and telemetry JSON archives are imported and verified once, then retained as `<name>.migrated-<ISO timestamp>.json`. If SQLite is unavailable, Orbit warns and retains JSON persistence. Back up the database through SQLite or with the backend stopped; copying an active database alone can miss data in its WAL. Settings export/restore and its JSON restore-intent journal are unchanged. The real Ubuntu integration and its remaining production boundaries are described in [docs/architecture.md](docs/architecture.md).

GGUF v2/v3 little-endian headers supply architecture, quantization, size label,
trained context and attention dimensions. Unreadable/unsupported headers retain
filename hints. Memory planning uses launch context, cache types and GPU layers;
partial offload scales weights and KV by the layer fraction. Compute overhead is
an allowance of 512 MiB plus 5% of GPU weights, not measured usage. Unsupported
cache layouts (including SWA, MLA and recurrent/hybrid models), split GGUF files,
projectors/draft models and explicit multi-GPU splits show estimate unavailable.
The largest fitting context is a capacity estimate, not a training/quality limit.
Preflight warnings for excessive context or full-offload memory never block launch.

## Notifications and resource history

In **Settings → Notifications**, save an ntfy topic URL (optionally an access token)
and/or an HTTP(S) webhook, select events, then use **Send test**. Webhooks receive
JSON; ntfy receives a titled plain-text message with the same metadata. Messages
exclude prompts, answers, logs and raw errors. Delivery runs separately from jobs,
uses a 10-second timeout and one retry after a one-second delay, and limits each
event key to once per 15 minutes (tests: once per 10 seconds). Settings shows the last delivery
result for each destination. Restart loops mean three observed automatic restarts
within five minutes; disk warnings trigger when a filesystem crosses 90% used.

URLs and tokens are masked in the UI and stored in private 0600
`data/notifications-private.json`, next to the configured `ORBIT_STATE` file.
Like the gateway registry, this file is excluded from settings backup/export;
preserve it separately when migrating. Notifications are disabled until configured.

**Settings → Health** also includes Resource history. The backend samples host
resources once a minute even with no browser connected; it never polls llama.cpp
for history. Generation speed is saved only when another operation already
observed a fresh value. Missing observations and backend restarts break chart
lines. GPU memory/power are summed across GPUs, temperature is the hottest GPU,
utilization is the average, and model-disk usage is the highest configured
filesystem usage. Inspect bucket values to see partial observations and gaps.

## GPU energy and automatic optimization

Open **Settings → Energy** to set a shared electricity price in CZK/kWh. Orbit applies the current rate to recorded consumption, including earlier readings. The overview shows the combined power of reporting GPUs when all readings are present. This excludes the CPU and the rest of the machine. Today and month-to-date use Prague time. Orbit averages adjacent one-minute readings, skips gaps and keeps 62 daily totals. Coverage shows how much time was measured. Short bursts between readings can be missed.

Under **Inference → Performance tuning**, choose a goal and confirm temporary model restarts. Orbit measures the original configuration and tries up to five alternatives, refining around the best initial result. It checks memory estimates and launch compatibility before trying changes. Each trial configuration must answer a simple arithmetic question and finish two identical generation requests.

- **Speed** favors generation tokens per second.
- **Efficiency** favors generated tokens per joule of GPU energy during requests.
- **Balanced** favors efficiency among results within 5% of the fastest eligible result.
- **Long context** favors the largest context setting that passes the short trials. Test your own long prompts before relying on it.

Efficiency and balanced runs require GPU power telemetry. Other GPU workloads affect the readings. The checks cannot establish general model quality. Orbit attempts to restore the original configuration on completion, cancellation or failure. Review the result before saving a preset or applying a change. Changes to the model, launch arguments, hardware or server binary can invalidate a recommendation.

## Checks

```bash
npm run lint
npm test
```

After deployment, `node scripts/verify-operations.mjs` checks the healthy current
model through real text requests. It refuses to start a stopped model, preserves
launch/projector settings and PID, removes its temporary pack and revokes its key.
Personal packs and response reports are private Ubuntu state; chat history stays
in the browser. Vision is deliberately excluded from the built-in chat and doctor.
Idle sleep is disabled by default; enable it in Settings → GPU workload. Applying
it restarts the model and clears KV cache, with an explicit confirmation.
