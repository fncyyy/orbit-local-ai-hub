import assert from "node:assert/strict";
import test from "node:test";
import { createConversation } from "../app/chat-storage.mjs";
import { loadPrompts, removePrompt, savePrompts, upsertPrompt } from "../app/prompt-library.mjs";
import { compactTokens, contextUsage } from "../app/context-usage.mjs";
import { appendFixture, fixtureFromTurn, suggestedExpectation } from "../app/check-fixture.mjs";
import { bestScores, launchTimes, sortModels, vramFit } from "../app/model-library.mjs";
import { applicablePreset, presetDiff } from "../app/preset-diff.mjs";
import { clientSnippets } from "../app/client-snippets.mjs";
import { classifyLogLine, filterLogs, logText } from "../app/log-filter.mjs";

const message = (role, content, extra = {}) => ({ id: crypto.randomUUID(), role, content, reasoning: "", status: "complete", metrics: {}, createdAt: new Date().toISOString(), ...extra });

test("prompt library upserts by name, sorts, and survives bad storage", () => {
  let prompts = upsertPrompt([], { id: "b", name: "Reviewer", text: "Review code.", temperature: 0.2 });
  prompts = upsertPrompt(prompts, { id: "a", name: "Analyst", text: "Be careful." });
  assert.deepEqual(prompts.map((item) => item.name), ["Analyst", "Reviewer"]);
  prompts = upsertPrompt(prompts, { id: "c", name: "reviewer", text: "Review harder." });
  assert.equal(prompts.length, 2);
  assert.equal(prompts.find((item) => item.id === "b").text, "Review harder.");
  assert.throws(() => upsertPrompt(prompts, { id: "d", name: " ", text: "x" }), /name/);
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  savePrompts(storage, prompts);
  assert.deepEqual(loadPrompts(storage), prompts);
  values.set("orbit-system-prompts", "{bad");
  assert.deepEqual(loadPrompts(storage), []);
  assert.equal(removePrompt(prompts, "a").length, 1);
});

test("context usage anchors on the latest reported total and estimates the rest", () => {
  assert.equal(contextUsage({ messages: [], contextTokens: 0 }), null);
  const messages = [message("user", "hi"), message("assistant", "hello", { metrics: { usage: { promptTokens: 900, completionTokens: 100 } } }), message("user", "x".repeat(400))];
  const usage = contextUsage({ messages, draft: "y".repeat(40), contextTokens: 4096 });
  assert.equal(usage.used, 1000 + 100 + 10);
  assert.equal(usage.estimated, true);
  assert.equal(usage.level, "ok");
  assert.equal(contextUsage({ messages: [message("assistant", "a", { metrics: { usage: { totalTokens: 3900 } } })], contextTokens: 4096 }).level, "critical");
  assert.equal(contextUsage({ messages: [], systemPrompt: "z".repeat(400), contextTokens: 1000 }).used, 100);
  assert.equal(compactTokens(950), "950");
  assert.equal(compactTokens(3200), "3.2k");
  assert.equal(compactTokens(32768), "32k");
  assert.equal(compactTokens(25_600), "25k");
  assert.equal(compactTokens(26_000), "26k");
});

test("a chat turn becomes a replayable check fixture", () => {
  const chat = createConversation({ alias: "current", temperature: 0.8, maxTokens: 512, systemPrompt: "Be brief." });
  chat.title = "Capital";
  chat.messages = [message("user", "Capital of France?"), message("assistant", "Paris is the capital.\nMore."), message("user", "And Spain?"), message("assistant", "Madrid.")];
  const fixture = fixtureFromTurn(chat, chat.messages[3].id, { name: "", kind: "contains", text: " Madrid " });
  assert.deepEqual(fixture.request.messages.map((item) => item.role), ["system", "user", "assistant", "user"]);
  assert.equal(fixture.request.temperature, 0);
  assert.equal(fixture.request.max_tokens, undefined);
  assert.deepEqual(fixture.expected, { kind: "contains", text: "Madrid", caseSensitive: false });
  assert.equal(fixture.name, "Capital");
  assert.throws(() => fixtureFromTurn(chat, chat.messages[0].id, { name: "x", kind: "contains", text: "a" }), /model reply/);
  assert.throws(() => fixtureFromTurn(chat, chat.messages[3].id, { name: "x", kind: "contains", text: " " }), /Enter the text/);
  assert.equal(suggestedExpectation("## Paris is the capital.\nMore."), "Paris is the capital.");
});

test("fixtures append with unique ids and respect the 30-check pack limit", () => {
  const fixture = { name: "x", request: { messages: [], max_tokens: 1, temperature: 0, stream: true }, expected: { kind: "contains", text: "a", caseSensitive: false }, maxLatencyMs: null };
  const pack = appendFixture({ name: "P", fixtures: [{ id: "check-2" }] }, fixture);
  assert.deepEqual(pack.fixtures.map((item) => item.id), ["check-2", "check-3"]);
  assert.throws(() => appendFixture({ name: "Full", fixtures: Array.from({ length: 30 }, (_, index) => ({ id: `c${index}` })) }, fixture), /30 checks/);
});

test("model library sorts by launches, scores, size and date, and reports VRAM fit", () => {
  const models = [{ name: "B", path: "/m/B.gguf", sizeBytes: 5, modifiedAt: "2026-01-01" }, { name: "A", path: "/m/A.gguf", sizeBytes: 9, modifiedAt: "2026-03-01" }, { name: "C", path: "/m/C.gguf", sizeBytes: 1 }];
  const launches = launchTimes([{ status: "ready", modelPath: "/m/C.gguf", createdAt: "2026-05-01T00:00:00Z" }, { status: "failed", modelPath: "/m/A.gguf", createdAt: "2026-06-01T00:00:00Z" }, { status: "ready", modelPath: "/m/B.gguf", createdAt: "2026-04-01T00:00:00Z" }]);
  const scores = bestScores([{ id: "r1", status: "completed", score: 40, model: "B.gguf", suiteName: "S" }, { id: "r2", status: "completed", score: 70, model: "/m/B.gguf", suiteName: "S" }, { id: "r3", status: "failed", score: 99, model: "/m/A.gguf" }], models);
  assert.deepEqual(sortModels(models, "name").map((m) => m.name), ["A", "B", "C"]);
  assert.deepEqual(sortModels(models, "size").map((m) => m.name), ["A", "B", "C"]);
  assert.deepEqual(sortModels(models, "modified").map((m) => m.name), ["A", "B", "C"]);
  assert.deepEqual(sortModels(models, "recent-launch", { launches }).map((m) => m.name), ["C", "B", "A"]);
  assert.deepEqual(sortModels(models, "score", { scores }).map((m) => m.name), ["B", "A", "C"]);
  assert.equal(scores.get("/m/B.gguf").runId, "r2");
  const gib = 1024 ** 3;
  assert.equal(vramFit(10 * gib, 24 * 1024).level, "fits");
  assert.equal(vramFit(22 * gib, 24 * 1024).level, "tight");
  assert.equal(vramFit(40 * gib, 24 * 1024).level, "exceeds");
  assert.equal(vramFit(10 * gib, null), null);
});

test("preset diff lists only valid fields that change", () => {
  const current = { context: 32768, gpuLayers: 99, threads: 16, batch: 1024, microBatch: 256, host: "0.0.0.0", flashAttention: true, memoryMap: true, continuousBatching: false, metrics: true, extra: "" };
  assert.deepEqual(applicablePreset({ context: "65536", flashAttention: "yes", extra: " --jinja ", bogus: 1 }), { context: 65536, extra: "--jinja" });
  assert.deepEqual(presetDiff(current, { context: 65536, gpuLayers: 99, flashAttention: false, extra: "--jinja" }), [
    { key: "context", label: "Context size", from: "32768", to: "65536" },
    { key: "flashAttention", label: "Flash attention", from: "on", to: "off" },
    { key: "extra", label: "Additional arguments", from: "none", to: "--jinja" },
  ]);
  assert.deepEqual(presetDiff(current, null), []);
});

test("client snippets use the endpoint and alias but never a key", () => {
  const snippets = clientSnippets("https://orbit.tail.ts.net/v1/", "fast");
  assert.deepEqual(snippets.map((item) => item.id), ["embeddings", "curl", "python", "javascript", "env", "continue", "open-webui"]);
  for (const snippet of snippets) {
    assert.match(snippet.code, /https:\/\/orbit\.tail\.ts\.net\/v1(?!\/\/)/);
    assert.match(snippet.code, /fast/);
    assert.doesNotMatch(snippet.code, /sk-|orbit_[a-z0-9]{8,}/i);
  }
});

test("log filtering classifies by content and keeps the newest lines when copying", () => {
  const entries = [{ at: null, stream: "stderr", message: "llama_model_load: loaded 32 layers" }, { at: null, stream: "stderr", message: "WARNING: n_ctx exceeds training context" }, { at: "2026-10-08T10:00:00Z", stream: "journal", message: "CUDA error: out of memory" }];
  assert.deepEqual(entries.map(classifyLogLine), ["info", "warning", "error"]);
  assert.equal(filterLogs(entries, { level: "problems" }).length, 2);
  assert.equal(filterLogs(entries, { level: "errors" }).length, 1);
  assert.equal(filterLogs(entries, { query: "LAYERS" }).length, 1);
  assert.equal(logText(entries, 1), "2026-10-08T10:00:00.000Z journal CUDA error: out of memory");
});

test("checks saved from the Playground pass the backend pack validator", async () => {
  const { validateCheckPack } = await import("../agent/inference-checks.mjs");
  const chat = createConversation({ alias: "current", temperature: 0.7, maxTokens: 1024, systemPrompt: "Be brief." });
  chat.title = "Capitals";
  chat.messages = [message("user", "Capital of France?"), message("assistant", "Paris.")];
  const pack = appendFixture({ name: "Saved from Playground", fixtures: [] }, fixtureFromTurn(chat, chat.messages[1].id, { name: "France", kind: "contains", text: "Paris" }));
  const validated = validateCheckPack(pack);
  assert.equal(validated.fixtures[0].id, "check-1");
  assert.equal(validated.fixtures[0].request.stream, true);
  assert.deepEqual(validated.fixtures[0].expected, { kind: "contains", text: "Paris", caseSensitive: false });
});
