import assert from "node:assert/strict";
import test from "node:test";
import { benchmarkGenerationOptions, isReasoningOnlyTokenLimit } from "../agent/benchmark-generation.mjs";
import { BUILT_IN_BENCHMARK_SUITES } from "../agent/benchmark-suites.mjs";

const suite = (id) => BUILT_IN_BENCHMARK_SUITES.find((item) => item.id === id);

test("MMLU-Pro keeps reasoning and receives the model’s native generation defaults", () => {
  const mmlu = suite("mmlu-pro-cross-domain-v1");
  const first = benchmarkGenerationOptions(mmlu, mmlu.tests[0], { temperature: 0.2 });
  const retry = benchmarkGenerationOptions(mmlu, mmlu.tests[0], { temperature: 0.2 }, 1);

  assert.equal(first.max_tokens, undefined);
  assert.equal(first.temperature, 0.2);
  assert.equal(first.chat_template_kwargs, undefined);
  assert.equal(retry.max_tokens, undefined);
  assert.deepEqual(retry.chat_template_kwargs, { enable_thinking: false });
});

test("IFEval disables hidden reasoning so constraints apply to the visible answer", () => {
  const ifeval = suite("ifeval-strict-v1");
  const options = benchmarkGenerationOptions(ifeval, ifeval.tests[0], {});

  assert.equal(options.max_tokens, undefined);
  assert.deepEqual(options.chat_template_kwargs, { enable_thinking: false });
});

test("only empty, reasoning-only length stops qualify for the one-time retry", () => {
  assert.equal(isReasoningOnlyTokenLimit({ finish_reason: "length", message: { content: "", reasoning_content: "working" } }), true);
  assert.equal(isReasoningOnlyTokenLimit({ finish_reason: "stop", message: { content: "", reasoning_content: "working" } }), false);
  assert.equal(isReasoningOnlyTokenLimit({ finish_reason: "length", message: { content: "A", reasoning_content: "working" } }), false);
});
