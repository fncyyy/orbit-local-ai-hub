import assert from "node:assert/strict";
import test from "node:test";
import { buildInferenceRuntimeStatus, createInferenceRuntimeTracker, latestGenerationActivity, parsePrometheusMetrics } from "../agent/inference-runtime.mjs";

test("builds active-model telemetry from llama.cpp props, slots, metrics, and systemd", () => {
  const metricsText = [
    "# TYPE llamacpp:predicted_tokens_seconds gauge",
    "llamacpp:predicted_tokens_seconds 84.17",
    "llamacpp:requests_processing 1",
  ].join("\n");
  const result = buildInferenceRuntimeStatus({
    props: { model_alias: "Qwen3.8-27B", model_ftype: "Q2_K - Medium", model_path: "/models/qwen.gguf", total_slots: 2, default_generation_settings: { n_ctx: 65536 } },
    slots: [
      { n_ctx: 65536, n_prompt_tokens: 82, n_prompt_tokens_processed: 53, is_processing: true, next_token: [{ n_decoded: 29 }] },
      { n_ctx: 65536, n_prompt_tokens: 0, n_prompt_tokens_processed: 0, is_processing: false, next_token: [{ n_decoded: 0 }] },
    ],
    metricsText,
    logs: [],
    service: { healthy: true, uptimeSeconds: 1034 },
  });

  assert.equal(result.model.alias, "Qwen3.8-27B");
  assert.equal(result.model.quantization, "Q2_K - Medium");
  assert.equal(result.throughput.tokensPerSecond, 84.17);
  assert.deepEqual(result.context, { usedTokens: 82, totalTokens: 131072, percent: 0.1, measured: true });
  assert.equal(result.requests.active, 1);
  assert.equal(result.requests.slots, 2);
  assert.equal(result.uptimeSeconds, 1034);
});

test("uses the latest llama.cpp generation timing when metrics are disabled", () => {
  const result = buildInferenceRuntimeStatus({
    props: { model_alias: "Gemma", model_ftype: "Q4_K_M", default_generation_settings: { n_ctx: 4096 } },
    slots: [{ n_ctx: 4096, n_prompt_tokens: 0, is_processing: false }],
    metricsText: "",
    logs: [
      { message: "prompt eval time = 100 ms / 10 tokens (100.00 tokens per second)" },
      { message: "eval time = 200 ms / 8 tokens (40.00 tokens per second)" },
    ],
    service: { healthy: true, uptimeSeconds: 12 },
  });

  assert.equal(result.throughput.tokensPerSecond, 40);
  assert.equal(result.requests.active, 0);
});

test("parses only finite Prometheus samples", () => {
  const metrics = parsePrometheusMetrics("llamacpp:requests_processing 2\nllamacpp:bad NaN\n");
  assert.equal(metrics.get("llamacpp:requests_processing"), 2);
  assert.equal(metrics.has("llamacpp:bad"), false);
});

test("derives throughput from counters when llama.cpp's gauge is zero", () => {
  const track = createInferenceRuntimeTracker({ now: () => 1_000 });
  const props = { model_alias: "Qwen", model_ftype: "Q4_K_M", model_path: "/models/qwen.gguf", total_slots: 1, default_generation_settings: { n_ctx: 4096 } };
  const first = track(buildInferenceRuntimeStatus({ props, slots: [], metricsText: "llamacpp:tokens_predicted_total 100\nllamacpp:tokens_predicted_seconds_total 2\nllamacpp:predicted_tokens_seconds 0\n", service: { healthy: true } }), "llamacpp:tokens_predicted_total 100\nllamacpp:tokens_predicted_seconds_total 2\nllamacpp:predicted_tokens_seconds 0\n");
  assert.equal(first.throughput.tokensPerSecond, 50);

  const secondMetrics = "llamacpp:tokens_predicted_total 140\nllamacpp:tokens_predicted_seconds_total 2.8\nllamacpp:predicted_tokens_seconds 0\n";
  const second = track(buildInferenceRuntimeStatus({ props, slots: [], metricsText: secondMetrics, service: { healthy: true } }), secondMetrics);
  assert.ok(Math.abs(second.throughput.tokensPerSecond - 50) < 0.001);
  assert.equal(second.throughput.source, "metrics-counter");
  assert.equal(second.throughput.stale, false);
});

test("retains the last real throughput when a scrape temporarily has no usable value", () => {
  let now = 1_000;
  const track = createInferenceRuntimeTracker({ now: () => now });
  const props = { model_alias: "Qwen", model_ftype: "Q4_K_M", model_path: "/models/qwen.gguf", total_slots: 1, default_generation_settings: { n_ctx: 4096 } };
  const firstMetrics = "llamacpp:predicted_tokens_seconds 72.5\nllamacpp:requests_processing 0\n";
  const first = track(buildInferenceRuntimeStatus({ props, slots: [], metricsText: firstMetrics, service: { healthy: true } }), firstMetrics);
  assert.equal(first.throughput.tokensPerSecond, 72.5);

  now += 5_000;
  const secondMetrics = "llamacpp:predicted_tokens_seconds 0\nllamacpp:requests_processing 0\n";
  const second = track(buildInferenceRuntimeStatus({ props, slots: [], metricsText: secondMetrics, service: { healthy: true } }), secondMetrics);
  assert.equal(second.throughput.tokensPerSecond, 72.5);
  assert.equal(second.throughput.source, "retained");
  assert.equal(second.throughput.stale, true);
});

test("remembers when generation activity was last observed via the rising predicted-tokens counter", () => {
  let now = 1_000;
  const track = createInferenceRuntimeTracker({ now: () => now });
  const props = { model_alias: "Qwen", model_ftype: "Q4_K_M", model_path: "/models/qwen.gguf", total_slots: 1, default_generation_settings: { n_ctx: 4096 } };

  // Baseline scrape: counter at 100 tokens, nothing processing.
  const baselineMetrics = "llamacpp:tokens_predicted_total 100\nllamacpp:tokens_predicted_seconds_total 2\nllamacpp:requests_processing 0\n";
  const baseline = track(buildInferenceRuntimeStatus({ props, slots: [], metricsText: baselineMetrics, service: { healthy: true } }), baselineMetrics);
  assert.equal(baseline.requests.lastActivityAt, null);

  // Later scrape: counter rose to 140 even though requests_processing is 0 again —
  // a generation completed between scrapes. This is exactly the "Requests: 0"
  // moment that used to look like the server never did anything.
  now += 60_000;
  const afterMetrics = "llamacpp:tokens_predicted_total 140\nllamacpp:tokens_predicted_seconds_total 2.8\nllamacpp:requests_processing 0\n";
  const after = track(buildInferenceRuntimeStatus({ props, slots: [], metricsText: afterMetrics, service: { healthy: true } }), afterMetrics);
  assert.equal(after.requests.active, 0);
  assert.ok(after.requests.lastActivityAt, "lastActivityAt should be set after a rising counter");
  assert.equal(new Date(after.requests.lastActivityAt).getTime(), now);
});

test("keeps the last generation time through sleep and model restarts", () => {
  let now = 1_000;
  const track = createInferenceRuntimeTracker({ now: () => now });
  const props = { model_alias: "Qwen", model_ftype: "Q4_K_M", model_path: "/models/qwen.gguf", total_slots: 1, default_generation_settings: { n_ctx: 4096 } };
  const scrape = (tokens, extra = {}, service = { healthy: true, pid: 1, startedAt: "a" }) => {
    const metrics = `llamacpp:tokens_predicted_total ${tokens}\nllamacpp:tokens_predicted_seconds_total ${tokens / 50}\nllamacpp:requests_processing 0\n`;
    return track(buildInferenceRuntimeStatus({ props: { ...props, ...extra }, slots: [], metricsText: metrics, service }), metrics);
  };

  scrape(100);
  now += 1_000;
  const generatedAt = new Date(now).toISOString();
  assert.equal(scrape(200).requests.lastActivityAt, generatedAt);

  now += 600_000;
  const asleep = track(buildInferenceRuntimeStatus({ props: { ...props, is_sleeping: true }, service: { healthy: true, pid: 1, startedAt: "a" } }), "");
  assert.equal(asleep.sleeping, true);
  assert.equal(asleep.requests.lastActivityAt, generatedAt, "sleep must not erase the last generation time");

  // A restarted process starts its counters from zero; that is not new activity.
  now += 1_000;
  assert.equal(scrape(5, {}, { healthy: true, pid: 2, startedAt: "b" }).requests.lastActivityAt, generatedAt);
});

test("merges completed gateway requests into the last generation time", () => {
  const tracked = "2026-10-10T10:00:00.000Z";
  const requests = [
    { status: "completed", createdAt: "2026-10-10T10:04:00.000Z", finishedAt: "2026-10-10T10:05:00.000Z" },
    { status: "failed", createdAt: "2026-10-10T11:00:00.000Z", finishedAt: "2026-10-10T11:00:01.000Z" },
    { status: "cancelled", createdAt: "2026-10-10T12:00:00.000Z" },
  ];
  assert.equal(latestGenerationActivity(tracked, requests), "2026-10-10T10:05:00.000Z");
  assert.equal(latestGenerationActivity(null, [{ status: "running", createdAt: "2026-10-10T09:00:00.000Z" }]), "2026-10-10T09:00:00.000Z");
  assert.equal(latestGenerationActivity("2026-10-10T13:00:00.000Z", requests), "2026-10-10T13:00:00.000Z");
  assert.equal(latestGenerationActivity(null, [{ status: "failed", createdAt: "2026-10-10T09:00:00.000Z" }]), null);
  assert.equal(latestGenerationActivity("not a date", null), null);
});
