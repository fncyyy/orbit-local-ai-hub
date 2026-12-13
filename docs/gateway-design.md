# Stable inference gateway

## Outcome

Orbit becomes the durable endpoint for local applications rather than a dashboard
that must be visited before every model change. Clients use `/v1` plus a revocable
app key and explicitly choose `current` or a saved alias. No automatic model
selection, invisible fallbacks, or prompt recording.

## Runtime contract

- One foreground GPU lease is shared by requests using the same verified launch.
  Its `--parallel` / `-np` argument determines concurrent capacity; missing,
  invalid, automatic, or unverified arguments fall back to one. Slot detection
  adds no `/props` or `/slots` polling, preserving native idle sleep.
- At most 16 requests wait in FIFO order. A different launch at the head waits for
  all active callbacks to settle; later matching requests cannot skip it. Waiting
  expires after 120 seconds; each active request expires after 600 seconds. Cold
  loads may take five minutes. Streaming occupies a slot through actual upstream
  EOF. Cancellation/deadline/shutdown retain slots and the GPU until callbacks,
  including launch verification/rollback, settle. Background GPU leases stay exclusive.
- `/v1/models`, `/v1/chat/completions`, and `/v1/embeddings` use app-key auth.
  Embeddings resolve aliases and `current` through the same loader/queue, share
  per-app queued-plus-running limits, and retain the existing request-body limit.
  Embeddings require a verified
  `--embedding` / `--embeddings` launch; disabled launches or upstream disabled
  errors return OpenAI-style `embeddings_disabled` errors with enablement guidance.
  Only reported prompt tokens are recorded, with zero completion tokens; missing
  usage stays unmeasured. Inputs and vectors are never persisted.
- Named aliases are immutable launch snapshots, captured from the active saved
  configuration or an existing preset. Re-saving explicitly replaces a mapping.
- A matching healthy process is reused without restart. A different configuration
  passes the existing installed-binary/file/port preflight, waits for direct model
  requests to finish, and is verified after launch. Launch failures restore the
  previous configuration. Cancellation during loading does not abandon rollback.
- Benchmarks, tuning, shootouts, launch controls, and configuration restore share
  the exclusion boundary. Requests to the raw model port bypass this coordination;
  route applications through the gateway for full queue guarantees.
- API keys authorize inference only, never administration. Gateway routes retain
  the deployment's Tailscale identity boundary. Credentials are hashed in a
  separate private atomic registry, excluded from public state and backups.
- Request history stores only bounded metadata and measured usage. Prompts,
  responses, reasoning, tools, embedding inputs/vectors, and raw credentials are not stored. Missing usage
  is marked partial rather than invented.

## Launch controls

Inference exposes Parallel slots (1–8, default one) and an Embeddings toggle.
The generated command shows `--parallel` and optional `--embedding`; preflight
checks both against the installed binary before any restart. The context window
is split between slots. Existing saved launch arguments populate these controls
without rewriting saved snapshots. Legacy presets move valid capability flags
from Additional arguments to the dedicated controls when edited. Some llama.cpp
builds restrict embedding launches to embedding models and disallow chat.

## UI direction

Extend Session, not redesign it: one ruled Settings section with an endpoint
strip, aliases and application keys, and compact recent activity. Reuse the
charcoal/sage or light Session palette, existing type, focused form controls, and
natural wrapping at 390px. Copy endpoint/example, capture alias, create/revoke key,
and show its secret exactly once. Five-second non-overlapping refresh with explicit
stale/error state; activity contains real backend values only.

## Verification

On Ubuntu, run `node scripts/verify-gateway.mjs` to exercise a healthy model,
streaming chat or embeddings, aliases and queuing. The script leaves stopped
models alone and removes its temporary key and alias after testing.

Registry privacy/revocation/reload tests, FIFO/cancellation/deadline regressions,
HTTP streaming, embeddings, auth, two-slot admission/drain, fairness and per-app
limit tests, launch reuse/switch/rollback tests, existing full
suite/build/lint, and deployed current-model requests without restarting that
model. Verify desktop/mobile controls and leave a local development server running.
