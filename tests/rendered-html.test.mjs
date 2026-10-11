import assert from "node:assert/strict";
import test from "node:test";

async function render() {
  const { default: handler } = await import("../dist/server/index.js");
  return handler(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
  );
}

test("server-renders the Orbit command center", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  const html = await response.text();
  assert.match(html, /<title>Orbit — Local AI Command Center<\/title>/i);
  assert.match(html, /Orbit/);
  assert.match(html, /System overview/);
  assert.match(html, /No active model/);
  assert.match(html, /Awaiting llama\.cpp telemetry/);
  assert.doesNotMatch(html, /codex-preview|react-loading-skeleton/i);
});

test("includes social metadata for local previews", async () => {
  const response = await render();
  const html = await response.text();
  assert.match(html, /property="og:title" content="Orbit — Local AI Command Center"/i);
  assert.match(html, /property="og:image" content="http:\/\/localhost:3000\/og\.png"/i);
  assert.match(html, /name="twitter:card" content="summary_large_image"/i);
});

test("disconnected dashboard renders navigable pages without fabricated readings or enabled process controls", async () => {
  const html = await (await render()).text();
  for (const page of ["overview", "models", "inference", "services", "benchmarks", "results", "settings", "playground"]) {
    assert.match(html, new RegExp(`href="#${page}"`));
  }
  assert.match(html, /Waiting for connection/);
  assert.match(html, /Collecting history/);
  assert.match(html, /<button disabled="">[\s\S]*?Start server<\/button>/);
  assert.match(html, /<button disabled="">[\s\S]*?Restart<\/button>/);
  assert.doesNotMatch(html, /38\.4|18\.2k|56% used/);
});
