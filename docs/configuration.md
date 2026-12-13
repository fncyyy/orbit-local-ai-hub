# Configuration and deployment

## Files and supported modes

`npm run setup -- --help` lists the supported setup flags. Paths supplied to setup
must be absolute. Model folders and an explicitly supplied executable/model must
exist. The default managed service ID is `llama-cpp`; the unit name is configurable.

| File | Purpose |
| --- | --- |
| `orbit.config.json` | UI target, indexed model folders, inference URL, allow-listed service definitions |
| `data/llama-launch.json` | Executable, working directory, structured launch fields and shell-free argv |
| `data/orbit-state.sqlite` | Installed private presets, benchmark prompts/answers, jobs and saved reports |
| `data/gateway-private.json` | App-key hashes and captured launch aliases |
| `data/notifications-private.json` | Notification destinations and tokens |
| `data/dev/` | Isolated local development configuration and state |

The root config, data directory, database sidecars, configuration temporary files,
and backups are ignored by Git. Other private directories belong outside the
checkout, or need their own ignore rules before publishing. Settings export excludes
gateway/notification credentials. Preserve those registries separately when migrating.
Back up SQLite through SQLite backup tooling or with the backend stopped; copying
an active main database alone can omit its WAL.

Linux installs use **user services for the UI, backend, and inference**, because
Orbit manages units through `systemctl --user`. Install under the same user who owns
your model files. Linger keeps the user service manager alive after logout. Native
widgets use a private HTTPS Tailscale Serve URL or the local backend URL. The widget
does not currently supply Basic authentication credentials; see its README.

## Development options

`npm run dev` starts the UI and backend together with an isolated profile.
On the host computer, choose **Settings → Updates → Check for updates**, then
**Update Orbit**. You can cancel while Orbit waits for active work to finish.
Orbit only fast-forwards a clean `main` branch in the official Git clone. Close
other launchers in that checkout first. Custom ports work with the updater.
Custom config files, separate services and remote dashboards require manual updates.

Orbit stops the UI and backend, saves profile JSON and SQLite files under
`.git/orbit-update/`, installs changed dependencies, then checks the backend
and dashboard on the same ports. A failed startup restores the previous code,
dependencies and profile. After an interruption, rerun `npm run dev` with the
same options to recover. Treat the latest backup as private. It can contain
credentials. Models stay on disk and chat history stays in the browser.

To change ports or load a configured installation, use one of these commands.

```bash
npm run dev -- --ui-port 5192 --backend-port 9473
npm run dev -- --config "$PWD/orbit.config.json"
```

If an SSH tunnel already forwards a remote backend to local port 19472,
start only the UI. The development proxy accepts loopback HTTP targets only.

```bash
ORBIT_DEV_BACKEND=http://127.0.0.1:19472 npm run dev:ui -- --port 5191
```

`npm run agent` starts the backend alone. To build and serve only the production
UI, run `npm run build` followed by `npm start`.

## Setup examples

```bash
npm run setup -- \
  --executable "/opt/llama.cpp/build/bin/llama-server" \
  --model-dir "$HOME/models" \
  --model-dir "/mnt/Models and data" \
  --model-port 8080 \
  --ui-port 3000 \
  --backend-port 9472
```

Loopback `127.0.0.1` is the default inference bind. A Tailscale IPv4 address or
explicit `0.0.0.0` can be selected; a raw model endpoint bound to all interfaces
bypasses Orbit’s authentication/queue. Use the Orbit `/v1` gateway for clients and
keep the raw inference endpoint private. Existing saved bind addresses are preserved.

After setup, edit `orbit.config.json` to add model roots or allow-listed services.
An inference service needs both `systemd.unit` and `launcher.configPath`. Its health
URL and `inference.chatUrl` must match its actual port/bind. `uiTarget` must match
the production UI port. Run the installer to render/start the user UI/backend units;
setup by itself does not install or start services.

The launch JSON specifies your executable and working directory. The UI updates
model/launch fields and checks the installed binary’s flag support before launching.
Extra flags stay explicit; executable paths are not accepted from browser requests.
Different llama.cpp forks may support different flags—use preflight before starting.

## Ubuntu services

Install Node.js 22.13+, npm and a compatible `llama-server` first. Run the
installer as the user who owns the models, using your own executable and folder.

```bash
bash scripts/install-ubuntu-user.sh \
  --executable "/opt/llama.cpp/build/bin/llama-server" \
  --model-dir "$HOME/models"
```

The installer runs `npm ci`, builds the UI and creates three systemd user units.
It starts `orbit-ui` and `orbit-backend` and leaves inference disabled. Open
[Orbit](http://127.0.0.1:9472) on that host, choose a model, and run preflight
in **Inference** before launching. The UI and llama.cpp default to loopback
ports 3000 and 8080 respectively.

For private remote access, connect Tailscale first and add `--tailscale-port 8443`
to the installer command. This enables identity checks and configures that
HTTPS Serve port, preserving other Serve ports. Use the printed URL in browsers,
API clients and the Mac widget. Keep internal ports on loopback and avoid public
reverse proxies.

To keep services running after logout, run `sudo loginctl enable-linger "$USER"`.
Alternatively, `sudo bash scripts/install-ubuntu.sh "$USER" --root "$PWD" [installer options]`
enables linger and runs the user installer. Set `ORBIT_NODE_PATH` and
`ORBIT_NPM_PATH` if the installer cannot find the user's Node.js and npm.

```bash
systemctl --user status orbit-ui orbit-backend orbit-llama-cpp
curl http://127.0.0.1:9472/api/health
tailscale serve status # if configured
```

Rerunning the installer preserves existing configuration, differing units and
active services. To apply a UI or backend update, run
`systemctl --user restart orbit-ui orbit-backend` when convenient. System-level
Orbit services require [manual migration](#existing-installations).

## Environment variables

Use shell environment variables for local commands, or a systemd user drop-in for
installed services. Setup configuration is JSON; copying a `.env` file is not
required. Environment values are read when a process starts.

| Variable | Default / use |
| --- | --- |
| `ORBIT_CONFIG` | Root private `orbit.config.json`; explicitly selects config for `npm run dev` |
| `ORBIT_DATA_DIR` | Setup’s private state/launcher directory, normally `data/` |
| `ORBIT_STATE` | Installed `data/orbit-state.json` pathname; SQLite replaces the extension with `.sqlite`. `npm run dev` ignores it. |
| `ORBIT_GATEWAY_STATE` | `gateway-private.json` beside installed state |
| `ORBIT_HOST` | Backend bind, normally `127.0.0.1` |
| `ORBIT_PORT` | Backend port, normally `9472` |
| `ORBIT_ALLOWED_HOSTS` | Additional trusted Host names/IPs, comma-separated |
| `ORBIT_REQUIRE_TAILSCALE_IDENTITY` | `true` for Serve installations; `false` for local development |
| `ORBIT_BASIC_AUTH_USER`, `ORBIT_BASIC_AUTH_PASSWORD` | Optional direct-tailnet Basic credentials; both required |
| `ORBIT_UI_PORT` | Local dev UI port, normally `5191` |
| `ORBIT_DEV_BACKEND` | `dev:ui` loopback proxy URL, e.g. `http://127.0.0.1:19472` |
| `ORBIT_DEV_IDENTITY` | Identity for a trusted loopback development tunnel |
| `ORBIT_NODE_PATH`, `ORBIT_NPM_PATH` | Installer tool paths, useful with user-managed Node installations |
| `NEXT_PUBLIC_SITE_URL` | Optional public metadata URL; no hosting is configured |
| `ORBIT_VERIFY_URL`, `ORBIT_VERIFY_SERVICE_ID` | Explicit deployment-verification target and service ID |
| `ORBIT_VERIFY_BASIC_USER`, `ORBIT_VERIFY_BASIC_PASSWORD` | Optional Basic credentials for operator verification |

Development uses separate state and gateway files in `data/dev/`, even when a real
config is explicitly selected. Its launcher/model configuration can still affect
the selected service, so select that config deliberately. Use `npm run dev:ui` for
an existing installed backend without creating a second backend.

To change an installed backend port, set it in the setup/installer unit rendering
and update your Serve mapping. To change the UI port, update both the rendered UI
unit and `uiTarget`. Existing files are not silently overwritten by setup flags.

## Access controls

Leave the backend and the dashboard renderer on loopback. Orbit expects a local HTTP `uiTarget` and accepts Tailscale identity headers only from a loopback connection with a login. Direct network binds configured through `ORBIT_HOST` require both Basic credentials. The separate **Use Tailscale IP** listener verifies the connecting device and account through Tailscale on each request. Use the private [Tailscale link](desktop.md#remote-access) for remote administration. Anyone who can access the local dashboard can administer the host, so use a trusted computer and keep the raw model port private.

Custom service definitions can be added or removed only from the host dashboard. Orbit omits its own `ORBIT_` environment variables when starting a managed service. Use a private key file supported by the service for credentials. Keep secrets out of command arguments, presets and logs. Model requests require the final endpoint URL because Orbit rejects redirects.

## Existing installations

On the computer running Orbit, open **Settings → Existing installation →
Search this computer**. Select a model now or choose one later, then click
**Add to stack** beside a trusted llama.cpp installation. Orbit checks that
program and creates a stopped stack on a free loopback port. Open **Services**
to choose a model or start it. **Inference** lets you switch between stacks.

Use the original installer to update an imported build. Removing its stack
stops only the process Orbit started and leaves the executable and models in
place. To track a running server without launching another copy, choose
**Monitor only**.

### Legacy systemd installations

Keep a backup and read `--help` before migration. `--upgrade` adds the configurable
launcher to a legacy `llama-cpp` definition while preserving its executable and
arguments. `--replace-units` replaces differing unit files only after backing them
up. Apply service restarts yourself at a suitable time.

`scripts/enable-configurable-llama.sh` prepares a legacy launcher/unit without
starting a model. `scripts/adopt-qwen-systemd.sh` is a compatibility entry point for
explicit adoption of an existing llama-server process; despite its historical
filename it uses supplied/private configuration rather than a Qwen-specific path.
Consult each script’s help for its required flags and lifecycle effects. None is
part of ordinary startup.

For optional direct-tailnet access, `scripts/configure-tailnet-direct.sh` verifies
the machine’s Tailscale IP, saves a private generated Basic password and a backend
drop-in, and restarts the backend. The normal HTTPS Serve deployment is recommended.

## Verification

`npm test` and widget tests use disposable fixtures and never call a real model.
Scripts named `verify-*` are explicit operator tools: some send real prompts,
download a public fixture, or launch/tune/restore configurations. Read the script
before running it against an installation. They are not run by CI or local startup.
Set `ORBIT_VERIFY_URL` for another backend and `ORBIT_VERIFY_SERVICE_ID` when its
inference service ID differs. Verification identity headers are trusted only on the
loopback Serve backend; they are not authentication for a public reverse proxy.

## CUDA Flash Attention

On Ubuntu with an NVIDIA GPU, Orbit checks the managed llama.cpp CUDA library
for Flash Attention kernels covering every supported key and value cache pair.
If the release only includes a subset, Orbit automatically builds the CUDA
backend for the visible GPUs with `GGML_CUDA_FA=ON` and
`GGML_CUDA_FA_QUANTS=all`. It keeps the official server and CUDA runtime.

The optional build takes several minutes and needs Git, CMake 3.24 or newer,
Ninja, GNU binutils, a compatible C++ compiler and the NVIDIA CUDA toolkit
with nvcc (12 or newer). Allow at least 4 GiB of free disk space and 3 GiB
of available RAM. Orbit checks the release and source revisions, inspects
the compiled kernel pairs and tests GPU detection in a staging folder.

**Settings → Local AI engine** shows the result. If the tools are unavailable
or the build fails, a new installation uses the standard CUDA kernels.
Choose **Repair installation** to retry or upgrade an existing installation.
An engine update that would drop verified full coverage keeps the prior engine.
Cached builds work offline. Changing the cache types is optional. The available
kernel pairs depend on the llama.cpp release, and models can impose additional
restrictions. CPU, Metal and Vulkan use their own implementations.
