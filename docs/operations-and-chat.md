# Operations and chat

## Runtime behavior

- Playground is a text chat workspace in the Session visual system. It uses
  the real gateway, not sample replies. Conversations, drafts and names persist
  in this browser; messages/reasoning are not retained in gateway audit logs.
  Streaming Markdown, safe code blocks/copy, edit/resend, regenerate/retry,
  cancellation and partial-output recovery are implemented. Default output budget
  is 4096. Raw HTML and remote image loading are disabled; no image attachments.
- The shared GPU scheduler gives foreground chat/app requests priority at safe
  checkpoints between benchmark answers and tuning trials. It does not interrupt
  an answer in progress. Background jobs restore their exact launch and verify
  model identity before continuing. Failed restoration is explicit. An external
  runtime without a restorable launch holds its lease rather than yielding unsafely.
- App profiles save a default alias, output token budget and pending request limit
  (queued plus running). Oversized requests fail explicitly rather than being
  silently truncated. Native llama.cpp fields cannot bypass the budget. Profiles
  are rechecked before execution so queued work obeys edits/revocations.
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
exercises streamed text, reported usage, cancellation, app profile budgets,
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


For development, `npm run dev` starts the isolated local workspace at
`http://127.0.0.1:5191`. See [the README](../README.md) for configuration and
loopback SSH tunnel options.
