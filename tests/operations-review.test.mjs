import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { validateOrbitChatBody } from "../agent/checked-completion.mjs";
import { evaluateCheck } from "../agent/inference-checks.mjs";
import { forwardGatewayResponse } from "../agent/gateway-http.mjs";

const messages = [{ role: "user", content: "Harmless fixture" }];

test("chat forwards caller options without an implicit output cap", () => {
  assert.equal(validateOrbitChatBody({messages}).max_tokens,undefined);
  assert.equal(validateOrbitChatBody({messages,n_predict:-1}).max_tokens,-1);
  assert.equal(validateOrbitChatBody({messages,max_tokens:234567}).max_tokens,234567);
  for (const fields of [{ n_predict: -3 }, { n_predict: 0 }, { max_tokens: 32, n_predict: 64 }, { max_tokens: 32, max_completion_tokens: 64 }]) {
    assert.throws(() => validateOrbitChatBody({ messages, ...fields }), { status: 400 });
  }
  const request = validateOrbitChatBody({ messages, max_completion_tokens: 64 });
  assert.equal(request.max_tokens, 64, "compatible field normalization preserves the requested value exactly");
  assert.equal(request.max_completion_tokens, undefined);
});

test("abnormal finish reasons cannot produce a passed personal or compatibility check", () => {
  const fixture = { expected: { kind: "exact", text: "ORBIT_OK", caseSensitive: true } };
  for (const finish_reason of ["error", "content_filter", "unknown"]) {
    const result = evaluateCheck(fixture, { durationMs: 1, value: { choices: [{ message: { content: "ORBIT_OK" }, finish_reason }] } });
    assert.equal(result.passed, false, `${finish_reason} is not successful answer completion`);
  }
});

async function streamFixture(t, frames) {
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(frames);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const headers = new Map();
  const chunks = [];
  let endCount = 0;
  const response = {
    destroyed: false,
    writableEnded: false,
    setHeader(name, value) { headers.set(name, value); },
    getHeader(name) { return headers.get(name); },
    writeHead() {},
    flushHeaders() {},
    write(chunk) { chunks.push(Buffer.from(chunk)); return true; },
    end() { endCount++; this.writableEnded = true; },
  };
  const forward = () => forwardGatewayResponse({
    response,
    body: { model: "current", messages, stream: true, max_tokens: 32 },
    prepared: { upstreamModel: "fixture" },
    signal: new AbortController().signal,
    target: `http://127.0.0.1:${server.address().port}/v1/chat/completions`,
  });
  forward.output = () => Buffer.concat(chunks).toString("utf8");
  forward.endCount = () => endCount;
  return forward;
}

test("gateway streams with provider error frames are failures even if DONE follows", async (t) => {
  const forward = await streamFixture(t, 'data: {"error":{"message":"fixture error"}}\n\ndata: [DONE]\n\n');
  await assert.rejects(forward());
});

test("gateway streams require a finished choice as well as DONE", async (t) => {
  const forward = await streamFixture(t, 'data: {"choices":[{"delta":{"content":"partial"}}]}\n\ndata: [DONE]\n\n');
  await assert.rejects(forward());
});

test("gateway streams reject malformed JSON instead of recording completed requests", async (t) => {
  const forward = await streamFixture(t, 'data: {broken\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  await assert.rejects(forward());
});

test("validated forwarding preserves raw multiline CRLF SSE bytes and ends only once", async (t) => {
  const frames = ': keepalive\r\nevent: message\r\ndata: {"choices":[\r\ndata: {"index":0,"delta":{"content":"é"},"finish_reason":"length"}]}\r\n\r\ndata: [DONE]\r\n\r\n';
  const forward = await streamFixture(t, frames);
  await forward();
  assert.equal(forward.output(), frames);
  assert.equal(forward.endCount(), 1);
});

test("rejected streaming outcomes do not end the writer before its error adapter handles them", async (t) => {
  const forward = await streamFixture(t, 'data: {"choices":[{"finish_reason":"error"}]}\n\ndata: [DONE]\n\n');
  await assert.rejects(forward(), { code: "upstream_incomplete_stream" });
  assert.equal(forward.endCount(), 0);
});
