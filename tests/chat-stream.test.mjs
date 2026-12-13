import assert from "node:assert/strict";
import test from "node:test";
import { ChatStreamError, chatErrorMessage, readChatResponse } from "../app/chat-stream.mjs";

function event(value, ending = "\n\n") { return `data: ${typeof value === "string" ? value : JSON.stringify(value)}${ending}`; }
function streamResponse(text, chunkSize = 1000) {
  const bytes = new TextEncoder().encode(text);
  return new Response(new ReadableStream({ start(controller) { for (let index = 0; index < bytes.length; index += chunkSize) controller.enqueue(bytes.slice(index, index + chunkSize)); controller.close(); } }), { headers: { "content-type": "text/event-stream" } });
}

test("SSE decoder preserves split UTF-8, CRLF frames, reasoning, finish reason and reported usage", async () => {
  const text = ": heartbeat\r\n\r\n" + event({ model: "actual-qwen", choices: [{ delta: { role: "assistant", reasoning_content: "Think 👋" } }] }, "\r\n\r\n") + event({ choices: [{ delta: { content: "héllo 世界" }, finish_reason: "stop" }] }, "\r\n\r\n") + event({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 }, timings: { predicted_per_second: 28.4 } }, "\r\n\r\n") + event("[DONE]", "\r\n\r\n");
  let clock = 100;
  const updates = [];
  const result = await readChatResponse(streamResponse(text, 1), { startedAt: 0, now: () => clock++, onUpdate: (snapshot) => updates.push(snapshot) });
  assert.equal(result.content, "héllo 世界");
  assert.equal(result.reasoning, "Think 👋");
  assert.equal(result.model, "actual-qwen");
  assert.equal(result.finishReason, "stop");
  assert.deepEqual(result.usage, { promptTokens: 12, completionTokens: 7, totalTokens: 19 });
  assert.equal(result.tokensPerSecond, 28.4);
  assert.ok(result.firstTokenMs >= 100);
  assert.ok(result.durationMs >= result.firstTokenMs);
  assert.equal(updates[0].content, "", "snapshot copies are not mutated by later events");
});

test("multi-line SSE data, comments and final un-delimited frame are supported", async () => {
  const text = 'event: message\nid: 1\ndata: {"choices":\ndata: [{"delta":{"content":"answer"},"finish_reason":"stop"}]}\n\n' + "data: [DONE]";
  assert.equal((await readChatResponse(streamResponse(text, 3))).content, "answer");
});

test("malformed stream frames fail visibly and preserve already received text", async () => {
  const response = streamResponse(event({ choices: [{ delta: { content: "kept" } }] }) + "data: {broken}\n\n");
  await assert.rejects(readChatResponse(response), (error) => error instanceof ChatStreamError && /malformed/.test(error.message) && error.snapshot.content === "kept" && !error.cancelled);
});

test("SSE error events expose the model error, without discarding partial reasoning", async () => {
  const response = streamResponse(event({ choices: [{ delta: { reasoning_content: "partial thought" } }] }) + event({ error: { message: "Context capacity exceeded", code: "context_length" } }));
  await assert.rejects(readChatResponse(response), (error) => error.message === "Context capacity exceeded" && error.snapshot.reasoning === "partial thought");
});

test("EOF before finish or DONE is a broken connection, not a successful answer", async () => {
  await assert.rejects(readChatResponse(streamResponse(event({ choices: [{ delta: { content: "partial" } }] }))), (error) => /before the reply finished/.test(error.message) && error.snapshot.content === "partial");
});

test("a reported finish reason may complete a stream without a DONE event", async () => {
  const result = await readChatResponse(streamResponse(event({ choices: [{ delta: { content: "short answer" }, finish_reason: "length" }] })));
  assert.equal(result.finishReason, "length");
  assert.equal(result.usage, null, "missing usage is not estimated");
  assert.equal(result.tokensPerSecond, null, "missing throughput is not fabricated from characters");
});

test("reasoning-only and empty replies are surfaced as errors with retained reasoning", async () => {
  const response = streamResponse(event({ choices: [{ delta: { reasoning_content: "used the budget" }, finish_reason: "length" }] }) + event("[DONE]"));
  await assert.rejects(readChatResponse(response), (error) => /no visible answer/.test(error.message) && error.snapshot.reasoning === "used the budget" && error.snapshot.finishReason === "length");
  await assert.rejects(readChatResponse(streamResponse(event({ choices: [{ delta: {}, finish_reason: "stop" }] }) + event("[DONE]"))), /empty answer/);
});

test("actual abort cancels the reader and preserves a partial answer", async () => {
  let cancelled = false;
  const controller = new AbortController();
  const response = new Response(new ReadableStream({ start(stream) { stream.enqueue(new TextEncoder().encode(event({ choices: [{ delta: { content: "partial" } }] }))); }, cancel() { cancelled = true; } }), { headers: { "content-type": "text/event-stream" } });
  await assert.rejects(readChatResponse(response, { signal: controller.signal, onUpdate: () => controller.abort() }), (error) => error.name === "AbortError" && error.cancelled && error.snapshot.content === "partial");
  assert.equal(cancelled, true);
});

test("already aborted requests do not consume a response", async () => {
  const signal = AbortSignal.abort();
  await assert.rejects(readChatResponse(streamResponse(event("[DONE]")), { signal }), (error) => error.cancelled && error.snapshot.content === "");
});

test("non-stream JSON works and only accepts reported nonnegative token counts", async () => {
  const response = new Response(JSON.stringify({ model: "observed-model", choices: [{ message: { content: "Answer", reasoning_content: "Thought" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: -1 }, timings: { predicted_per_second: 0 } }), { headers: { "content-type": "application/json" } });
  const result = await readChatResponse(response);
  assert.equal(result.content, "Answer");
  assert.equal(result.reasoning, "Thought");
  assert.equal(result.model, "observed-model");
  assert.deepEqual(result.usage, { promptTokens: 5, completionTokens: 2 });
  assert.equal(result.tokensPerSecond, 0);
});

test("HTTP JSON and non-JSON failures produce clear messages", async () => {
  await assert.rejects(readChatResponse(new Response(JSON.stringify({ error: { message: "Gateway queue full" } }), { status: 429 })), /Gateway queue full/);
  await assert.rejects(readChatResponse(new Response("<html>bad gateway</html>", { status: 502 })), /failed \(502\)/);
  assert.equal(chatErrorMessage({ error: "Unknown model alias" }), "Unknown model alias");
  assert.equal(chatErrorMessage({ message: "Invalid temperature" }), "Invalid temperature");
});

test("oversized events fail before parsing; later chunks after DONE do not alter the answer", async () => {
  await assert.rejects(readChatResponse(streamResponse(`data: ${" ".repeat(1_000_001)}\n\n`, 200_000)), /oversized/);
  const result = await readChatResponse(streamResponse(event({ choices: [{ delta: { content: "answer" }, finish_reason: "stop" }] }) + event("[DONE]") + event({ choices: [{ delta: { content: "not part of answer" } }] })));
  assert.equal(result.content, "answer");
});

test("long replies stream past the previous cumulative character cutoff", async () => {
  const part = "abc".repeat(110000);
  const chunk = event({choices:[{delta:{content:part}}]});
  const result = await readChatResponse(streamResponse(chunk + chunk + event({choices:[{delta:{content:"finished"},finish_reason:"stop"}]}) + event("[DONE]"), 65536));
  assert.equal(result.content,part+part+"finished");
});

test("mixed SSE line endings work even when CRLF spans two reads", async () => {
  const text = event({ choices: [{ delta: { content: "first" } }] }, "\n\r\n")
    + event({ choices: [{ delta: { content: " second" }, finish_reason: "stop" }] }, "\r\n\r")
    + event("[DONE]", "\r\r");
  for (const size of [1, 2, 3, 64, text.length]) {
    const reply = await readChatResponse(streamResponse(text, size));
    assert.equal(reply.content, "first second");
  }
});

test("cancelling while consuming a buffered batch stops at the last displayed token", async () => {
  const controller = new AbortController();
  const text = event({ choices: [{ delta: { content: "keep" } }] })
    + event({ choices: [{ delta: { content: " later" }, finish_reason: "stop" }] })
    + event("[DONE]");
  const seen = [];
  await assert.rejects(
    readChatResponse(streamResponse(text), {
      signal: controller.signal,
      onUpdate: ({ content }) => {
        seen.push(content);
        controller.abort();
      },
    }),
    (error) => error.cancelled && error.snapshot.content === "keep",
  );
  assert.deepEqual(seen, ["keep"]);
});
