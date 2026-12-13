import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

test("production start script serves Orbit HTML and built client assets on loopback", { timeout: 20000 }, async (t) => {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  const root = new URL("../", import.meta.url);
  const child = spawn("npm", ["run", "start"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), NODE_ENV: "production" },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, "SIGTERM");
    await exited;
  });
  const url = `http://127.0.0.1:${port}`;
  let response;
  for (let attempt = 0; attempt < 100; attempt++) {
    assert.equal(child.exitCode, null, output);
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      break;
    } catch { await delay(50); }
  }
  assert.ok(response, `Node UI did not start: ${output}`);
  assert.match(output, /127\.0\.0\.1/);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/html/);
  const html = await response.text();
  assert.match(html, /<title>Orbit — Local AI Command Center<\/title>/);
  assert.match(html, /System overview/);
  const assetPath = html.match(/(?:src|href)="(\/_next\/static\/[^"?]+\.(?:js|css))"/)?.[1];
  assert.ok(assetPath, "HTML must reference a built client JS or CSS asset");
  const asset = await fetch(`${url}${assetPath}`);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get("content-type"), /javascript|text\/css/);
  const expected = await readFile(new URL(`dist/client${assetPath}`, root));
  assert.deepEqual(Buffer.from(await asset.arrayBuffer()), expected);
  const favicon = await fetch(`${url}/favicon.svg`);
  assert.equal(favicon.status, 200);
  assert.match(favicon.headers.get("content-type"), /image\/svg\+xml/);
});
