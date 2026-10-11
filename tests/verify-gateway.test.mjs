import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import test from "node:test";

async function runFixture(t, { embeddings = false, healthy = true, serviceId = "llama-cpp" } = {}) {
  const requests = [];
  let alias;
  let completed = 0;
  const server = createServer(async (req, res) => {
    let text = ""; for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : undefined;
    requests.push({ method: req.method, path: req.url, body });
    const json = (value, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    if (req.url === "/api/services") return json({ services: [{ id: serviceId, healthy, pid: healthy ? 42 : null }] });
    if (req.url === "/api/benchmarks/active") return json(null);
    if (["/api/tuning", "/api/shootouts"].includes(req.url)) return json({ active: null });
    if (req.url === "/api/inference/launch-config") return json({ args: embeddings ? ["--embeddings"] : [] });
    if (req.url === "/api/gateway/clients") return json({ client: { id: "fixture" }, key: "orbit_fixture" }, 201);
    if (req.url.startsWith("/api/gateway/aliases/")) { alias = req.method === "PUT" ? req.url.split("/").at(-1) : undefined; return json({ ok: true }); }
    if (req.url.endsWith("/revoke")) return json({ ok: true });
    if (req.url === "/v1/models") return json({ data: [{ id: "current" }, { id: alias }] }, !req.headers.authorization || requests.some((item) => item.path.endsWith("/revoke")) ? 401 : 200);
    if (req.url === "/v1/embeddings") {
      assert.equal(embeddings, true); completed++;
      return json({ data: [{ embedding: [0.5], index: 0 }], usage: { prompt_tokens: 1 } });
    }
    if (req.url === "/v1/chat/completions") {
      assert.equal(embeddings, false); completed++;
      if (body.stream) { res.writeHead(200, { "content-type": "text/event-stream" }); return res.end('data: {"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\ndata: [DONE]\n\n'); }
      return json({ choices: [{ message: { content: "fixture" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    }
    if (req.url === "/api/gateway") return json({ active: null, queued: [], recentRequests: [{ id: "metadata" }, { id: "metadata2" }], clients: [{ id: "fixture", stats: { completed, usageMeasuredRequests: completed } }] });
    if (req.url === "/api/state") return json({});
    json({ error: "unexpected fixture route" }, 404);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const child = spawn(process.execPath, ["scripts/verify-gateway.mjs"], { cwd: new URL("..", import.meta.url), env: { ...process.env, ORBIT_VERIFY_URL: `http://127.0.0.1:${server.address().port}`, ORBIT_VERIFY_SERVICE_ID: serviceId }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; }); child.stderr.on("data", (chunk) => { output += chunk; });
  const code = await new Promise((resolve) => child.once("exit", resolve));
  return { code, output, requests, completed };
}

for (const embeddings of [false, true]) test(`deployment verification exercises ${embeddings ? "embeddings" : "chat"} without model lifecycle changes`, async (t) => {
  const result = await runFixture(t, { embeddings });
  assert.equal(result.code, 0, result.output); assert.equal(result.completed, 4);
  assert.equal(result.requests.filter((item) => item.path === "/api/services").length, 2, "PID checked before and after");
  assert.ok(result.requests.some((item) => item.path.endsWith("/revoke")));
  assert.ok(result.requests.some((item) => item.method === "DELETE" && item.path.includes("/aliases/")));
  assert.ok(result.requests.filter((item) => item.method !== "GET").every((item) => item.path.startsWith("/api/gateway/") || item.path.startsWith("/v1/")));
});

test("deployment verification still refuses to start a stopped model before creating any app key", async (t) => {
  const result = await runFixture(t, { healthy: false });
  assert.notEqual(result.code, 0); assert.match(result.output, /never starts a stopped one/);
  assert.deepEqual(result.requests.map((item) => [item.method, item.path]), [["GET", "/api/services"]]);
});

test("deployment verification uses the selected service rather than assuming the author's installation", async (t) => {
  const result = await runFixture(t, { serviceId: "my-inference" });
  assert.equal(result.code, 0, result.output);
  assert.equal(result.completed, 4);
});
