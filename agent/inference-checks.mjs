import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { validateOrbitChatBody } from "./checked-completion.mjs";

const problem = (message, status = 400) => Object.assign(new Error(message), { status });
const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);
const clone = (value) => structuredClone(value);
const fingerprint = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function boundedText(value, maximum, label) {
  if (typeof value !== "string" || !value.trim() || value.length > maximum)
    throw problem(`${label} is required and must be at most ${maximum} characters`);
  return value.trim();
}

export function validateCheckPack(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw problem("Expected a check pack");
  const name = boundedText(value.name, 120, "Pack name");
  if (!Array.isArray(value.fixtures) || !value.fixtures.length || value.fixtures.length > 30)
    throw problem("A pack needs 1–30 checks");
  const fixtures = value.fixtures.map((fixture, index) => {
    const name = boundedText(fixture.name, 120, `Check ${index + 1} name`);
    const request = validateOrbitChatBody({ ...fixture.request, model: "current" });
    delete request.model;
    request.stream = fixture.request?.stream === true;
    const expected = fixture.expected;
    if (!expected || !["exact", "contains", "json", "tool"].includes(expected.kind))
      throw problem(`Check ${index + 1} needs an exact, contains, JSON, or tool expectation`);
    let expectation;
    if (["exact", "contains"].includes(expected.kind))
      expectation = {
        kind: expected.kind,
        text: boundedText(expected.text, 16000, "Expected text"),
        caseSensitive: expected.caseSensitive !== false,
      };
    else if (expected.kind === "json") {
      if (expected.value === undefined) throw problem("A JSON check needs an expected value");
      expectation = { kind: "json", value: clone(expected.value) };
    } else {
      expectation = { kind: "tool", name: boundedText(expected.name, 100, "Expected tool name") };
      if (expected.arguments !== undefined) expectation.arguments = clone(expected.arguments);
    }
    if (Buffer.byteLength(JSON.stringify(expectation)) > 20000) throw problem("Check expectation is too large");
    const maxLatencyMs = fixture.maxLatencyMs ?? null;
    if (maxLatencyMs !== null && (!Number.isInteger(maxLatencyMs) || maxLatencyMs < 100 || maxLatencyMs > 600000))
      throw problem("Latency limit must be 100–600000 ms, or null");
    return {
      id: fixture.id && /^[a-zA-Z0-9_-]{1,64}$/.test(fixture.id) ? fixture.id : `check-${index + 1}`,
      name,
      request,
      expected: expectation,
      maxLatencyMs,
    };
  });
  if (new Set(fixtures.map((fixture) => fixture.id)).size !== fixtures.length)
    throw problem("Check ids must be unique within a pack");
  const pack = { name, fixtures };
  if (Buffer.byteLength(JSON.stringify(pack)) > 1024 * 1024) throw problem("Check pack exceeded 1 MiB");
  return pack;
}

export function evaluateCheck(fixture, result) {
  const choice = result.value?.choices?.[0];
  const message = choice?.message;
  const content = typeof message?.content === "string" ? message.content.trim() : "";
  const finishReason = choice?.finish_reason ?? null;
  if (finishReason === "length")
    return { passed: false, detail: "Output token limit reached; this is not a complete answer" };
  if (!finishReason) return { passed: false, detail: "The model did not report a finish reason" };
  if (!["stop", "tool_calls", "function_call"].includes(finishReason))
    return { passed: false, detail: `The model did not complete normally (${finishReason})` };
  const expected = fixture.expected;
  let passed = false,
    detail;
  if (expected.kind === "exact") {
    passed = expected.caseSensitive ? content === expected.text : content.toLowerCase() === expected.text.toLowerCase();
    detail = passed
      ? "Exact answer matched"
      : content
        ? "Answer did not match the expected text"
        : "No visible answer was returned";
  } else if (expected.kind === "contains") {
    passed = expected.caseSensitive
      ? content.includes(expected.text)
      : content.toLowerCase().includes(expected.text.toLowerCase());
    detail = passed ? "Required text found" : content ? "Required text was missing" : "No visible answer was returned";
  } else if (expected.kind === "json") {
    try {
      passed = isDeepStrictEqual(JSON.parse(content), expected.value);
      detail = passed ? "Valid JSON matched the expected value" : "JSON was valid but its value did not match";
    } catch {
      detail = "Answer was not valid JSON";
    }
  } else {
    const matching = message?.tool_calls?.find(
      (call) => call.type === "function" && call.function?.name === expected.name,
    );
    if (!matching) detail = "Expected structured tool call was missing";
    else {
      try {
        const args = JSON.parse(matching.function.arguments);
        passed = expected.arguments === undefined || isDeepStrictEqual(args, expected.arguments);
        detail = passed ? "Tool name and JSON arguments matched; no tool was executed" : "Tool arguments did not match";
      } catch {
        detail = "Tool arguments were not valid JSON";
      }
    }
  }
  if (passed && fixture.maxLatencyMs && result.durationMs > fixture.maxLatencyMs)
    return {
      passed: false,
      detail: `Answer matched but took ${result.durationMs} ms (limit ${fixture.maxLatencyMs} ms)`,
    };
  return { passed, detail };
}

export function compatibilityFixtures() {
  const message = (content) => [
    { role: "system", content: "Follow the requested format. Do not add explanations." },
    { role: "user", content },
  ];
  return [
    {
      id: "chat",
      name: "Text completion",
      request: {
        messages: message("Reply with exactly ORBIT_OK"),
        max_tokens: 4096,
        temperature: 0,
        chat_template_kwargs: { enable_thinking: false },
      },
      expected: { kind: "exact", text: "ORBIT_OK" },
    },
    {
      id: "stream",
      name: "Streaming completion",
      request: {
        messages: message("Reply with exactly STREAM_OK"),
        max_tokens: 4096,
        stream: true,
        temperature: 0,
        chat_template_kwargs: { enable_thinking: false },
      },
      expected: { kind: "exact", text: "STREAM_OK" },
    },
    {
      id: "json",
      name: "Structured JSON",
      request: {
        messages: message('Return only JSON: {"status":"ok","count":7}'),
        max_tokens: 4096,
        temperature: 0,
        chat_template_kwargs: { enable_thinking: false },
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "orbit_probe",
            strict: true,
            schema: {
              type: "object",
              properties: { status: { type: "string", enum: ["ok"] }, count: { type: "integer", enum: [7] } },
              required: ["status", "count"],
              additionalProperties: false,
            },
          },
        },
      },
      expected: { kind: "json", value: { status: "ok", count: 7 } },
    },
    {
      id: "tools",
      name: "Structured tool call",
      request: {
        messages: message("Call orbit_probe with city set to Prague. Do not answer in text."),
        max_tokens: 4096,
        temperature: 0,
        chat_template_kwargs: { enable_thinking: false },
        tools: [
          {
            type: "function",
            function: {
              name: "orbit_probe",
              description: "Harmless compatibility test; nothing is executed.",
              parameters: {
                type: "object",
                properties: { city: { type: "string", enum: ["Prague"] } },
                required: ["city"],
                additionalProperties: false,
              },
            },
          },
        ],
        tool_choice: { type: "function", function: { name: "orbit_probe" } },
      },
      expected: { kind: "tool", name: "orbit_probe", arguments: { city: "Prague" } },
    },
  ];
}

/** Durable personal checks and compatibility jobs. No browser connection owns execution. */
export function createInferenceChecks({ store, describe, complete }) {
  let active = null;
  const load = async () => {
    const state = await store.load();
    return {
      packs: Array.isArray(state.checkPacks) ? state.checkPacks : [],
      runs: Array.isArray(state.checkRuns) ? state.checkRuns : [],
    };
  };
  const updateRun = (id, patch) =>
    store.update((state) => {
      const run = state.checkRuns?.find((item) => item.id === id);
      if (run) Object.assign(run, patch);
    });
  const publicRun = (value) => {
    const run = { ...value };
    delete run.pinnedConfig;
    return run;
  };

  async function execute(run, fixtures, controller, desiredConfig) {
    const results = [];
    try {
      for (const fixture of fixtures) {
        controller.signal.throwIfAborted();
        await updateRun(run.id, { currentCheck: fixture.name, completed: results.length });
        let result;
        try {
          const answer = await complete({
            body: { ...fixture.request, model: run.alias },
            signal: controller.signal,
            desiredConfig,
          });
          const evaluated = evaluateCheck(fixture, answer);
          const message = answer.value.choices[0].message;
          result = {
            id: fixture.id,
            name: fixture.name,
            ...evaluated,
            response: String(message?.content ?? "").slice(0, 16000),
            reasoning: String(message?.reasoning_content ?? message?.reasoning ?? "").slice(0, 8000),
            toolCalls: message?.tool_calls ?? [],
            finishReason: answer.value.choices[0].finish_reason ?? null,
            durationMs: answer.durationMs,
            firstTokenMs: answer.firstTokenMs ?? null,
            usage: answer.usage ?? null,
            modelPath: answer.modelPath ?? null,
            configFingerprint: answer.configFingerprint ?? null,
          };
        } catch (error) {
          if (controller.signal.aborted) throw error;
          result = {
            id: fixture.id,
            name: fixture.name,
            passed: false,
            detail: error.message ?? "Check failed",
            response: "",
            durationMs: null,
            firstTokenMs: null,
            usage: null,
          };
        }
        results.push(result);
        await updateRun(run.id, { results: clone(results), completed: results.length });
      }
      await updateRun(run.id, {
        status: results.every((result) => result.passed) ? "completed" : "failed",
        passed: results.filter((result) => result.passed).length,
        finishedAt: new Date().toISOString(),
        currentCheck: null,
      });
    } catch (error) {
      await updateRun(run.id, {
        status: controller.signal.aborted ? "cancelled" : "failed",
        error: controller.signal.aborted ? "Stopped by user" : error.message,
        passed: results.filter((result) => result.passed).length,
        finishedAt: new Date().toISOString(),
        currentCheck: null,
      });
    } finally {
      if (active?.id === run.id) active = null;
    }
  }

  return {
    current: () => active?.id ?? null,
    async state() {
      const state = await load();
      return {
        packs: state.packs.map(({ fixtures, ...pack }) => ({ ...pack, checkCount: fixtures.length })),
        runs: state.runs.map(({ results, ...run }) => ({
          ...publicRun(run),
          results: results.map((value) => {
            const result = { ...value };
            delete result.response;
            delete result.reasoning;
            delete result.toolCalls;
            return result;
          }),
        })),
        activeId: active?.id ?? null,
      };
    },
    async getPack(id) {
      const pack = (await load()).packs.find((item) => item.id === id);
      if (!pack) throw problem("Unknown check pack", 404);
      return clone(pack);
    },
    async getRun(id) {
      const run = (await load()).runs.find((item) => item.id === id);
      if (!run) throw problem("Unknown check run", 404);
      return publicRun(clone(run));
    },
    async savePack(value, id) {
      if (id && active?.packId === id) throw problem("Wait for this pack's active run before editing it", 409);
      const checked = validateCheckPack(value);
      const now = new Date().toISOString();
      let saved;
      await store.update((state) => {
        state.checkPacks ??= [];
        const existing = id ? state.checkPacks.find((pack) => pack.id === id) : null;
        if (id && !existing) throw problem("Unknown check pack", 404);
        if (!existing && state.checkPacks.length >= 50) throw problem("Keep at most 50 personal check packs");
        saved = {
          ...checked,
          id: existing?.id ?? randomUUID(),
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
          fingerprint: fingerprint(checked),
        };
        if (existing) state.checkPacks[state.checkPacks.indexOf(existing)] = saved;
        else state.checkPacks.push(saved);
      });
      return saved;
    },
    async deletePack(id) {
      if (active?.packId === id) throw problem("Stop the pack's active run before deleting it", 409);
      await store.update((state) => {
        if (!state.checkPacks?.some((pack) => pack.id === id)) throw problem("Unknown check pack", 404);
        state.checkPacks = state.checkPacks.filter((pack) => pack.id !== id);
      });
    },
    async start({ kind = "regression", packId, alias = "current" } = {}) {
      if (active) throw problem("A compatibility or personal check is already running", 409);
      if (
        !["doctor", "regression"].includes(kind) ||
        typeof alias !== "string" ||
        !/^[a-z][a-z0-9_-]{0,47}$/.test(alias)
      )
        throw problem("Choose a check type and model alias");
      // Reserve synchronously before any asynchronous validation.
      const id = randomUUID();
      const controller = new AbortController();
      active = { id, controller, packId: kind === "regression" ? packId : null };
      try {
        const description = await describe(alias);
        const pack = kind === "regression" ? (await load()).packs.find((item) => item.id === packId) : null;
        if (kind === "regression" && !pack) throw problem("Choose a saved personal check pack", 404);
        const fixtures = kind === "doctor" ? compatibilityFixtures() : clone(pack.fixtures);
        const run = {
          id,
          kind,
          packId: pack?.id ?? null,
          name: pack?.name ?? "Compatibility check",
          alias,
          packFingerprint: pack?.fingerprint ?? null,
          modelPath: description.modelPath,
          configFingerprint: description.configFingerprint,
          createdAt: new Date().toISOString(),
          status: "running",
          total: fixtures.length,
          completed: 0,
          passed: 0,
          results: [],
          ...(kind === "doctor"
            ? {
                untested: [
                  {
                    name: "Vision",
                    detail: "Image requests are intentionally excluded. Text checks do not certify vision support.",
                  },
                ],
              }
            : {}),
        };
        await store.update((state) => {
          state.checkRuns ??= [];
          state.checkRuns.unshift(run);
          state.checkRuns = state.checkRuns.slice(0, 100);
        });
        void execute(run, fixtures, controller, description.config).catch(() => {
          active = null;
        });
        return publicRun(run);
      } catch (error) {
        active = null;
        throw error;
      }
    },
    cancel(id) {
      if (!active || active.id !== id) throw problem("This check is not running", 409);
      active.controller.abort();
      return { ok: true };
    },
    async recover() {
      const state = await load();
      if (!state.runs.some((run) => !TERMINAL.has(run.status))) return;
      await store.update((next) => {
        for (const run of next.checkRuns ?? [])
          if (!TERMINAL.has(run.status))
            Object.assign(run, {
              status: "interrupted",
              currentCheck: null,
              error: "Orbit restarted before this check finished. Run it again to verify the configuration.",
              finishedAt: new Date().toISOString(),
            });
      });
    },
    close() {
      active?.controller.abort();
    },
  };
}
