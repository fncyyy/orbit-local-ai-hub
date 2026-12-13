import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import test from "node:test";
import { modelGguf } from "./gguf-fixture.mjs";

test("model API exposes real header metadata and preserves filename fallback", async (t) => {
  const dir = await mkdtemp("/tmp/orbit-model-api-");
  const reservation = createServer();
  await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const port = reservation.address().port; await new Promise((resolve) => reservation.close(resolve));
  await writeFile(`${dir}/config.json`, JSON.stringify({ modelDirectories: [dir], services: [], uiTarget: "http://127.0.0.1:1" }));
  await writeFile(`${dir}/wrong-70B-Q8_0.gguf`, modelGguf());
  await writeFile(`${dir}/fallback-7B-Q5_0.gguf`, "GGUF-short");
  const child = spawn(process.execPath, ["agent/server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, ORBIT_CONFIG: `${dir}/config.json`, ORBIT_STATE: `${dir}/state.json`, ORBIT_GATEWAY_STATE: `${dir}/gateway.json`,
      ORBIT_PORT: String(port), ORBIT_HOST: "127.0.0.1", ORBIT_REQUIRE_TAILSCALE_IDENTITY: "false", ORBIT_BASIC_AUTH_USER: "", ORBIT_BASIC_AUTH_PASSWORD: "" }, stdio: "ignore",
  });
  t.after(async () => {
    if (child.exitCode === null) { const exited = new Promise((resolve) => child.once("exit", resolve)); child.kill("SIGTERM"); await exited; }
    await rm(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  for (let n = 0; n < 100; n++) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* Test backend starting. */ }
    if (child.exitCode !== null) throw new Error("Test backend exited");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const response = await fetch(`${base}/api/models`); assert.equal(response.status, 200);
  const { models } = await response.json(); assert.equal(models.length, 2);
  const actual = models.find((model) => model.filename.startsWith("wrong"));
  assert.equal(actual.quantization, "Q4_K_M"); assert.equal(actual.parameters, "8B");
  assert.equal(actual.architecture, "llama"); assert.equal(actual.trainedContext, 4096);
  assert.equal(actual.metadata.blockCount, 32); assert.equal(actual.metadata.headCountKv, 8);
  assert.equal(actual.metadata.chatTemplate, true);
  const fallback = models.find((model) => model.filename.startsWith("fallback"));
  assert.equal(fallback.quantization, "Q5_0"); assert.equal(fallback.parameters, "7B");
  assert.equal(fallback.metadata, null); assert.ok(fallback.metadataReason);
});
