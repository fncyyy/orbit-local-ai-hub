import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const source = (await readFile(new URL("../app/desktop-settings.tsx", import.meta.url), "utf8")).replace('import "./desktop-settings.css";', "");
let compiled = ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
for (const name of ["react", "react/jsx-runtime"]) compiled = compiled.replaceAll(`"${name}"`, JSON.stringify(import.meta.resolve(name)));
compiled = compiled.replaceAll('"./machine-links.mjs"', JSON.stringify(new URL("../app/machine-links.mjs", import.meta.url).href));
const api = ts.transpileModule(await readFile(new URL("../app/orbit-api.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
compiled = compiled.replaceAll('"./orbit-api"', `"data:text/javascript;base64,${Buffer.from(api).toString("base64")}"`);
const { DesktopRelease, desktopAction, MacPairing } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);
function render(changes = {}, props = {}) {
  const settings = { enabled: true, version: "0.3.0", feed: true, platform: "linux", hostname: "inference-host", arch: "arm64", ...changes };
  return renderToStaticMarkup(createElement(DesktopRelease, { settings, action: assert.fail, ...props }));
}

test("desktop updates identify the target machine and distinguish package downloads from dashboard updates", () => {
  const linux = render();
  assert.match(linux, /Version 0.3.0/);
  assert.match(linux, /Linux arm64 on inference-host/);
  assert.match(linux, /Check for updates/);
  assert.doesNotMatch(linux, /Restart when idle|Mac widget/);
  const mac = render({ platform: "darwin", feed: false });
  assert.match(mac, /macOS arm64/);
  assert.match(mac, /Mac widget/);
  assert.match(mac, /Install a signed update from disk/);
  assert.doesNotMatch(mac, /Check for updates/);
});

test("desktop release actions distinguish availability, verification, pending restart and recovery", () => {
  const available = render({ available: "0.5.0", staged: "0.4.0" });
  assert.match(available, /→ 0.5.0/);
  assert.match(available, /Update when idle/);
  const ready = render({ staged: "0.4.0", previous: "0.2.0", result: "Restored your previous version." });
  assert.match(ready, /Restart when idle/);
  assert.match(ready, /Return to 0.2.0 when idle/);
  assert.match(ready, /Restored your previous version/);
  const rollback = render({ queued: "rollback", previous: "0.2.0", staged: "0.4.0" });
  assert.match(rollback, /→ 0.2.0/);
  assert.match(rollback, /Cancel restart/);
  assert.doesNotMatch(rollback, /Check for updates|Verify update|0.4.0/);
  const pending = render({ queued: "apply", pending: true });
  assert.match(pending, /disabled=""[^>]*>Restarting/);
  assert.doesNotMatch(pending, /Cancel restart/);
  assert.match(render({}, { error: "Bad signature" }), /role="alert">Bad signature/);
});

test("the approved update version must survive download and verification before a restart can be queued", async (t) => {
  const requests = [];
  let staged = "0.4.0";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/desktop");
    requests.push(JSON.parse(options.body));
    return Response.json({ staged });
  });
  const expectedVersion = "0.4.0";
  await desktopAction({ available: expectedVersion }, "stage");
  assert.deepEqual(requests.splice(0), [
    { action: "stage", expectedVersion },
    { action: "apply", expectedVersion },
  ]);
  staged = "0.5.0";
  await assert.rejects(desktopAction({ available: expectedVersion }, "stage"), /available version changed/);
  assert.deepEqual(requests.splice(0), [{ action: "stage", expectedVersion }]);
  await desktopAction({ previous: "0.2.0" }, "rollback");
  await desktopAction({}, "cancel");
  assert.deepEqual(requests, [{ action: "rollback", expectedVersion: "0.2.0" }, { action: "cancel" }]);
});

test("Linux pairing and standalone widget settings open the corresponding Mac confirmation", () => {
  const pair = "orbit-desktop://connect?url=https%3A%2F%2Fexample.org&service=fixture";
  const linux = renderToStaticMarkup(createElement(MacPairing, { pair, linux: true }));
  assert.match(linux, /Pair with Mac/);
  assert.match(linux, /Link and Open/);
  assert.match(linux, /orbit-desktop:\/\/connect.*service=fixture/);
  const widget = renderToStaticMarkup(createElement(MacPairing, { pair, linux: false }));
  assert.match(widget, /Pair Mac widget/);
  assert.match(widget, /orbit-widget:\/\/connect.*service=fixture/);
  assert.doesNotMatch(widget, /Link and Open/);
});
