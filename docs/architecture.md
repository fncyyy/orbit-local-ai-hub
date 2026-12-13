# Orbit architecture

Orbit is a local-first command center with a narrow UI-to-backend boundary. The repository now includes a restricted Ubuntu backend that supplies real hardware telemetry, scans configured GGUF folders, supervises allow-listed services, proxies llama.cpp streaming, and fronts the production UI through one loopback port. Tailscale Serve is the only intended remote entry point. When the backend is unavailable, the UI shows disconnected/unavailable readings. Local development starts a real loopback backend with an isolated empty service profile.

## Production topology

The production version should keep the web UI unprivileged and run a separate localhost-only desktop agent:

1. **React UI** — dashboards, configuration, playground, benchmark authoring, and comparison.
2. **Orbit backend** — process supervision, filesystem scanning, health checks, hardware telemetry, and a loopback API. It binds to `127.0.0.1`, checks Tailscale logins on Serve connections, and limits adding and removing custom service commands to the local dashboard. Only commands or allow-listed user systemd units declared in `orbit.config.json` may start. Long-running inference servers should use user systemd units so lifecycle state, restart policy, PID ownership, and journals survive Orbit backend restarts.
3. **SQLite store** — service definitions, presets, experiments, runs, judge passes, and raw generations. Store large artifacts by content hash on disk.
4. **Backend adapters** — normalize `buildCommand`, `capabilities`, `health`, `metrics`, `streamChat`, and `version`. `llama.cpp` is the first adapter; vLLM, SGLang, and Ollama can implement the same contract later.
5. **Evaluation workers** — execute immutable benchmark snapshots, record raw outputs first, and run human or model judges as a second stage.

The generated command must always be inspectable before launch. Service groups should be dependency graphs with bounded health-check retries, not shell scripts hidden behind a single button.

## Request boundary

`agent/request-guard.mjs` validates Host before authentication or routing, including
the proxied UI and `/v1`. Its allow-list includes loopback, `ORBIT_HOST`, the
machine hostname, Tailscale's IPv4/IPv6 ranges, `*.ts.net`, and comma-separated
`ORBIT_ALLOWED_HOSTS` entries. It does not resolve client-supplied DNS names.
Admin mutations additionally validate both Origin and Fetch Metadata when present;
authentication alone does not authorize a cross-site browser mutation. Native
clients may omit both headers and send empty POSTs, preserving installed widgets.
Nonempty bodies parsed by admin endpoints must be JSON. UI calls use relative same-origin URLs and
JSON bodies; exports are read-only GETs.

The installer optionally configures Tailscale Serve's TCP HTTP proxy to `127.0.0.1:9472`. That proxy
preserves Host and sets `X-Forwarded-Proto: https` for HTTPS requests (see
[Tailscale's proxy implementation](https://github.com/tailscale/tailscale/blob/main/ipn/ipnlocal/serve.go)).
Orbit trusts that scheme header only from loopback in Tailscale-identity mode;
it never trusts `X-Forwarded-Host`. Direct-tailnet configuration instead binds to
the Tailscale IP with Basic auth and uses the actual HTTP scheme. Other reverse
proxy topologies are not automatically trusted.

GET handlers read configuration, jobs, logs and telemetry without changing saved
settings or service lifecycle. Failed journal reads return a transient error entry
without appending to the log buffer. Telemetry sampling updates observation caches;
idle-policy guards suppress `/slots` and `/metrics` polls that could reset native
sleep timers. Health-history recording and reconciliation of an externally started
active stack run on the independent five-second observer timer, rather than GET.

Administration routes live in `agent/routes/`, grouped by area. Each factory
takes explicit dependencies and returns an async boolean handler. Areas with
interleaved routes have separate contiguous handlers so `agent/server.mjs` keeps
the original route and job-guard order. Mutable config and launch/recovery flags
are read through getters; startup, construction, mutation serialization, observers
and shutdown stay in the server. `agent/http-utils.mjs` shares JSON responses, body
limits and validation.


## Persistence boundaries

The Ubuntu backend stores private state in SQLite via `node:sqlite` (Node.js
22.13+). `ORBIT_STATE` remains the JSON-compatible pathname, defaulting to
`data/orbit-state.json`; the database lives in the same directory with the same
basename and a `.sqlite` extension. `createStore(path)` retains its `load()`,
`update(mutator)` and `path` contract. Loads return clones of committed cached
state; mutations serialize, operate on clones, and commit atomically before
replacing the cache. Throwing mutators leave the cache and database untouched.

`state_items` stores each top-level array element as `(collection, id, position,
json)`; `state_collections` retains empty arrays, and `state_fields` holds other
fields, including state version 5. Arrays include presets, experiments, suites,
benchmark runs (with answers), shootout/judge/launch/download/tuning jobs,
check packs/runs and health events. Health snapshots, last working launch and
active inference service are fields. All additional top-level fields survive.
Only inserted, changed, deleted or reordered rows are written; ordering remains
explicit, including newest-first archives. Synthetic position keys cover items
without string ids; occurrence keys preserve duplicate ids. State normalization
and version migrations are unchanged. Mutations still clone and serialize the
full state to compare rows; only disk writes are incremental. Large answers
remain within their run/job row, which is rewritten when that row changes.

The database uses WAL, `synchronous=NORMAL` and a five-second busy timeout. The
database, WAL and shared-memory files are private (0600). State and telemetry use
the same database, with separate connections. Orbit is the sole state writer;
external SQL edits are not reflected in the in-process state cache. Back up a
running database using SQLite backup tooling, or stop the backend before copying
it. Do not copy only the main file while WAL writes are active. NORMAL preserves
atomicity but recent commits may be lost on host power failure.

On first initialization, existing JSON is normalized, imported in one transaction
and verified by a deep-equal round-trip before being renamed to
`<name>.migrated-<ISO timestamp>.json`. Import/verification errors retain the
original JSON and fail startup. A pending migration marker allows a failed rename
or a crash between commit and rename to resume safely. Once initialized, SQLite
is authoritative; a leftover JSON file is ignored with a warning. If `node:sqlite`
cannot be imported, one warning announces the original atomic JSON fallback.
Node's SQLite experimental warning is left intact rather than globally suppressed.

Browser storage retains device-local choices such as theme, favorites and chat
history. `orbit.config.json`, the settings restore-intent journal
(`${ORBIT_STATE}.restore-intent.json`), `gateway-private.json` and
`notifications-private.json` remain separate JSON files. Settings backups still
allow-list directories, recording choices, presets and suites; restore replaces
these while preserving archives and retains the same journal replay semantics.
Shootouts still freeze suites, link candidate runs and record launch restoration.

Raw generations are immutable. Derived scores and summaries should retain their rubric, judge model, answer order, pass number, and evaluator version so results can be recalculated without losing provenance.

## GGUF metadata and memory planning

`agent/gguf-metadata.mjs` reads only v2/v3 little-endian header metadata with
buffered file-descriptor reads. Tokenizer contents are skipped; no tensor table
or tensor payload is parsed. Reads are capped at 16 MiB, metadata traversal at
256 MiB, arrays at two million entries, and retained layer arrays at 4096 entries.
Failures return a reason and preserve filename hints. A bounded process-local
cache keys results by realpath, size and mtime, including concurrent reads.
These limits deliberately make unusually large headers unavailable; parsing a
header does not verify tensor integrity or model compatibility.

`app/memory-plan.mjs` is shared by the UI and launch preflight. Reviewed standard
attention layouts use per-layer GQA heads and separate K/V cache byte widths.
GPU weights and KV scale with the offloaded layer fraction; compute overhead
is a separate allowance. Unsupported architectures and allocations return no
total. Models uses the saved launch configuration (32k/f16/full-offload defaults
when absent); Inference uses the current form, including quoted extra arguments.
Capacity is GPU 0 total memory, not free memory. CPU RAM, other GPU users,
runtime buffer/cache alignment and batch-dependent allocation are excluded.
Preflight only compares GPU memory when exactly one GPU is measured and never
turns memory/context warnings into failed checks.

## Pairwise model judging

State version 5 adds `judgeJobs` while preserving version 4 runs and other collections.
`agent/judge-runner.mjs` freezes pairs from completed saved runs (or two completed
shootout candidates), matching both prompt id and recorded prompt text. Missing or
unrecorded prompts are excluded. It never writes source runs or deterministic scores.
Each prompt receives AB and BA passes with temperature 0 and a 2048-token output
budget. Verdict parsing accepts JSON fences and trailing text, validates the strict
winner/confidence/reason schema, and treats malformed or truncated output as errors.
Normalized ordering disagreement is an inconsistency, counted as a tie in totals.

Pass records are append-only and retain both run ids, prompt ids, rubric text and
id/version, prompt-template/evaluator versions, alias, resolved model path, launch
fingerprint, answer order, pass number, raw visible output, verdict, timings and status.
Job inputs freeze the paired answers; mutable progress and summaries stay within the
judge job. Retention keeps 20 finished jobs, at most 100 pairs and 8 MiB of inputs per
job. Oversized raw output is marked truncated at 32,000 characters and never parsed.

Judges hold a background GPU lease around the existing gateway model loader and
checked-completion collector, yield between passes, and verify model/config identity
before sending inputs. Switching needs explicit confirmation of the selected launch
fingerprint. The verified baseline stack/config is persisted before execution and
restored under a cleanup lease, including cancellation and startup recovery. Recovery
marks unfinished jobs interrupted without regenerating or modifying retained passes.
Foreground `current` requests use the baseline while a judge job is active. Aliases
and launch settings cannot be edited during judging. Other-stack judge aliases use
the gateway's existing stack transition; restoration returns the active stack and
its configuration, without stopping other managed stacks.

Authenticated administration routes are `GET /api/judge`, `GET /api/judge/options`,
`POST /api/judge/start`, `GET /api/judge/:id`, and `POST /api/judge/:id/cancel`.
The jobs tray and activity notification feed expose metadata only. The comparison
UI labels opinions separately from deterministic scores and shows both ordered
reasons, errors, provenance and aggregate wins/ties/losses.

## Host resource history and notifications

Host resource history uses `telemetry_samples` in the private state database.
Each observation inserts or replaces only its minute row and deletes expired
observations, bounded to 10,080 minute samples (seven days); old observations are
also filtered on read. Existing `telemetry-history.json` beside `ORBIT_STATE` is
imported, verified and renamed once using the same migration protocol. The JSON
fallback retains the original atomic archive rewrite. Missing measurements remain
null. Restarted observers explicitly
mark their first sample as a gap, including restarts within one minute. The history
observer reuses host/GPU/disk samplers and only retains generation speed already
observed within 90 seconds, without calling llama.cpp. `GET /api/telemetry/history`
accepts `range=1h|6h|24h|7d` and returns at most 360 time buckets with per-metric
min/avg/max/count/complete; partial buckets retain statistics but break chart lines.

Outbound notification settings, ntfy token, webhook URL, bounded dedupe timestamps
and last delivery results live in private 0600 `notifications-private.json` beside
`ORBIT_STATE`. Atomic writes serialize settings and status changes. This registry
is excluded from settings backups/restore and never exposes full saved URLs or
tokens through the API. Public settings use masked placeholders; omitted PATCH
fields preserve credentials and explicit empty strings clear them. Health
transitions use one injected notify function; a store decorator observes committed
terminal job transitions across runners, skipping nested shootout benchmarks and
waiting for restoration outcomes. Launch preflight and gateway rollback failures
also use the injected function. Intentional stops/restarts suppress stopped-state
alerts during the action and for ten seconds afterward. Host restarts are observed
as gaps, not inferred crashes.

Delivery uses a bounded in-memory queue (100 waiting events), separate from event
sources, HTTP(S) POST without embedded URL credentials or redirects, a ten-second
timeout and one retry after one second for connection errors, HTTP 429 or 5xx.
Event keys are limited to one delivery attempt per fifteen minutes, including after
backend restarts. Messages contain only fixed event descriptions and selected
identifiers/status metadata. Last status/error is sanitized, without response
bodies or destination URLs. Queued deliveries are best-effort: shutdown may lose
pending events, and no observer can detect downtime while Orbit is offline.

## ChatGPT/Codex subscription access

The time-boxed investigation found a supported path, but it belongs in the desktop agent rather than this browser bundle:

- Official OpenAI documentation says Codex supports **Sign in with ChatGPT** for subscription access and API-key sign-in for separately metered usage.
- The official Codex SDK is intended for integrating Codex into an application and runs server-side with a local Codex runtime.
- For a rich embedded client, the official Codex app-server protocol exposes authentication, conversation history, approvals, and streaming agent events.

Therefore a maintainable provider can be added by launching the official local Codex app-server from the desktop agent and forwarding its typed events over the authenticated loopback API. Orbit must not read Codex credential files, browser cookies, ChatGPT sessions, or internal web endpoints. The browser-only prototype intentionally stops at the provider boundary because it cannot securely spawn or supervise the required local process.

Official references:

- [Codex authentication](https://developers.openai.com/codex/auth)
- [Codex SDK](https://developers.openai.com/codex/sdk)
- [Codex app-server](https://developers.openai.com/codex/app-server)
