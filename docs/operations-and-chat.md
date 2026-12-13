# Operations and chat

## Compare models

Run a shootout to give two to four GGUF models the same prompts and launch
settings. Orbit saves each run with its timings and answers, then restores
the original configuration.

In **Results → Compare two saved runs**, choose **Judge with a model…**,
select `current` or a gateway alias, and review the rubric. A different launch
requires confirmation. Orbit asks twice with the answers in reverse order.
Disagreement counts as a tie and is flagged as inconsistent. Invalid or
truncated verdicts are excluded. Judge opinions stay separate from test scores.

Each job accepts 1–100 prompt pairs and up to 8 MiB of inputs. Orbit keeps the
latest 20 finished jobs, including visible verdicts of up to 32,000 characters.
After an interruption, Orbit attempts to restore the previous launch on restart.
Rerun the comparison for a complete result.

## Estimate memory and tune performance

Orbit reads GGUF v2/v3 headers and estimates memory from weights, context size,
cache types and GPU layers. Partial offload scales weights and cache by layer
fraction. The compute allowance is 512 MiB plus 5% of GPU weights. Split files,
unsupported cache layouts, projectors, draft models and explicit multi-GPU
splits can make the estimate unavailable. A context that fits in memory can
still exceed the model's training context. Preflight warnings allow you to proceed.

In **Inference → Performance tuning**, choose a goal and confirm temporary
restarts. Orbit tests the original configuration and up to five alternatives.
Each must answer an arithmetic question and finish two identical generation
requests.

- **Speed** favors tokens per second.
- **Efficiency** favors tokens per joule of GPU energy.
- **Balanced** favors efficiency within 5% of the fastest eligible result.
- **Long context** favors the largest context that passes the short trials.
  Test your own long prompts before relying on it.

Efficiency and Balanced require GPU power readings. Other GPU workloads affect
the results. Orbit attempts to restore the original configuration when tuning
ends, including after cancellation or failure. Review the result before saving
a preset or applying changes. Retest after changing hardware, models or builds.

## Monitor resources and energy

**Settings → Resources** shows seven days of one-minute samples. Orbit collects
host readings even with the browser closed. It records generation speed only
when another operation observes it. Gaps indicate missing samples or restarts.
Inspect bucket values for details. NVIDIA readings require `nvidia-smi`.

Across GPUs, Orbit sums memory and power, averages utilization and shows the
highest temperature. Model disk usage reflects the fullest configured filesystem.

Under **Settings → Energy**, set the price in CZK/kWh. Orbit applies it to
past and present GPU consumption. CPU and other system power are excluded.
Orbit averages adjacent one-minute readings, skips gaps and keeps 62 daily
totals in Prague time. Check coverage when comparing costs. Short bursts
between samples can be missed.

## Set up notifications

In **Settings → Notifications**, enter an ntfy topic URL and optional token,
an HTTP(S) webhook, or both. Tokens require HTTPS or localhost. Changing the
topic URL clears the saved token. Select events and choose **Send test**. Webhooks
receive JSON and ntfy receives plain text. Both omit prompts, answers, logs
and raw errors. Settings shows the latest delivery result.

Orbit retries once after a one-second delay, with a ten-second timeout per
attempt. Each event key is limited to one delivery per 15 minutes, or ten
seconds for tests. Three automatic restarts in five minutes trigger a restart
loop alert. Disk alerts trigger at 90% usage.

Keep a separate private copy of `data/notifications-private.json` when migrating.
[Settings backups](configuration.md#files-and-supported-modes) exclude this
file and the gateway registry.

## Runtime behavior

- Playground is a text chat workspace in the Session visual system. It uses
  the real gateway, not sample replies. Conversations, drafts and names persist
  in this browser; messages/reasoning are not retained in gateway audit logs.
  Streaming Markdown, safe code blocks/copy, edit/resend, regenerate/retry,
  cancellation and partial-output recovery are implemented. Reply length follows the model and its context window. Raw HTML and remote image loading are disabled; no image attachments.
- The shared GPU scheduler gives foreground chat/app requests priority at safe
  checkpoints between benchmark answers and tuning trials. It does not interrupt
  an answer in progress. Background jobs restore their exact launch and verify
  model identity before continuing. Failed restoration is explicit. An external
  runtime without a restorable launch holds its lease rather than yielding unsafely.
- App profiles save a default alias and a limit on queued and running requests.
  Orbit imposes no output token budget. API clients can still request a shorter
  answer. Orbit checks for revoked keys and removed aliases before execution.
- Compatibility checks submit real text/SSE/JSON-schema/tool-call requests through
  the same gateway. Tool calls are inspected, never executed. Vision is excluded.
- Personal packs hold 1–30 real requests with exact/contains/semantic JSON/tool
  expectations and optional round-trip latency limits. Runs pin the configuration,
  survive closing the browser, support cancellation and preserve reports. Incomplete
  output cannot pass. All saved reports remain accessible after a pack is deleted.
- Native idle sleep is opt-in and currently disabled. Settings can save it for the
  next launch or explicitly apply/restart after confirmation. Dashboard polling
  skips endpoints that wake/reset the native timer; sleeping clears cached speed.
  Unknown request/context values are displayed as unavailable, not invented zeroes.

## Verification

Run local release checks with `npm run lint`, `npm run typecheck`,
`npm run format:check` and `npm test`.

For an explicitly configured, healthy model, `scripts/verify-operations.mjs`
exercises streamed text, reported usage, cancellation, app profiles,
compatibility checks and saved multi-turn checks.
`scripts/verify-gpu-scheduling.mjs` checks foreground priority between benchmark
answers and configuration restoration. These checks send real inference requests;
run them against your chosen host when ready. They remove their temporary fixtures
and revoke their temporary app keys, and refuse to start a stopped model.
Set `ORBIT_VERIFY_URL` and `ORBIT_VERIFY_SERVICE_ID` to choose the target.

Keep deployment logs, screenshots and backup locations in ignored private storage.

## Boundaries

Clients calling raw port 1234 bypass scheduling. Use Orbit's `/v1` gateway for
coordinated GPU access. The compatibility doctor certifies the recorded model and
configuration, not arbitrary applications or vision. Personal checks need tasks
and expectations representative of your actual workflow; the editable starter is
an example, not a reputable model-quality benchmark. Vision is excluded from
these text-only checks.
