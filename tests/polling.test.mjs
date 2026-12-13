import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../app/orbit-api.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { createPoll, startPolling } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

function browser() {
  globalThis.window = globalThis;
  globalThis.document = new EventTarget();

}

test("polls never overlap and a late response after cleanup is ignored", async t => {
  browser();
  const pending = Promise.withResolvers();
  let requests = 0;
  let signal;
  const results = [];
  const { run, stop } = createPoll(5000, 10000, current => {
    signal = current;
    requests++;
    return pending.promise;
  }, value => results.push(value), assert.fail);
  t.after(() => {
    stop();
    delete globalThis.window;
    delete globalThis.document;
  });
  const first = run();
  await run();
  assert.equal(requests, 1);
  stop();
  assert.ok(signal.aborted);
  pending.resolve("stale");
  await first;
  await run();
  assert.deepEqual(results, []);
  assert.equal(requests, 1);
});

test("hidden panels refresh when visible and stop listening after cleanup", async t => {
  browser();
  document.hidden = true;
  let requests = 0;
  const values = [];
  const stop = startPolling(5000, async () => ++requests, value => values.push(value), assert.fail);
  t.after(() => {
    stop();
    delete globalThis.window;
    delete globalThis.document;
  });
  const changed = () => document.dispatchEvent(new Event("visibilitychange"));
  changed();
  assert.equal(requests, 0);
  document.hidden = false;
  changed();
  await Promise.resolve();
  assert.deepEqual(values, [1]);
  stop();
  changed();
  assert.equal(requests, 1);
});

test("failed refreshes report the error and allow another poll", async t => {
  browser();
  const values = [];
  let first = true;
  const { run, stop } = createPoll(5000, 10000, async () => {
    if (first) {
      first = false;
      throw new Error("offline");
    }
    return "connected";
  }, value => values.push(value), error => values.push(error.message));
  t.after(() => {
    stop();
    delete globalThis.window;
    delete globalThis.document;
  });
  await run();
  await run();
  assert.deepEqual(values, ["offline", "connected"]);
});
