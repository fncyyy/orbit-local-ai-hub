import assert from "node:assert/strict";
import test from "node:test";
import { formatHash, parseHash } from "../app/routes.mjs";
import { isTypingTarget, shortcutAction, SEQUENCE_TIMEOUT_MS } from "../app/shortcuts.mjs";
import { hostAlerts, raisedAlerts } from "../app/host-alerts.mjs";
import { appendSample, sparklinePath } from "../app/sparkline.mjs";
import { setupSteps } from "../app/setup-steps.mjs";
import { nextRefreshRate, readRefreshRate, writeRefreshRate } from "../app/refresh-rate.mjs";

test("hash routes carry a page and an encoded detail", () => {
  assert.deepEqual(parseHash(""), { page: "Overview", detail: null });
  assert.deepEqual(parseHash("#Models"), { page: "Models", detail: null });
  assert.deepEqual(parseHash(formatHash("Models", "/m/My Model.gguf")), { page: "Models", detail: "/m/My Model.gguf" });
  assert.equal(formatHash("Results", "run 1"), "#results/run%201");
  assert.deepEqual(parseHash("#nope/x"), { page: "Overview", detail: null });
  assert.deepEqual(parseHash("#results/%E0%A4%A"), { page: "Results", detail: null });
});

const key = (value, extra = {}) => ({ key: value, metaKey: false, ctrlKey: false, altKey: false, target: { tagName: "BODY" }, ...extra });

test("g-sequences navigate, single keys trigger actions", () => {
  const first = shortcutAction(key("g"), null, 1000);
  assert.equal(first.action, null);
  assert.deepEqual(shortcutAction(key("m"), first.pending, 1500).action, { type: "navigate", page: "Models" });
  assert.equal(shortcutAction(key("m"), first.pending, 1000 + SEQUENCE_TIMEOUT_MS + 1).action, null);
  assert.equal(shortcutAction(key("x"), first.pending, 1100).action, null);
  assert.deepEqual(shortcutAction(key("?"), null).action, { type: "help" });
  assert.deepEqual(shortcutAction(key("/"), null).action, { type: "search" });
  assert.deepEqual(shortcutAction(key("c"), null).action, { type: "new-chat" });
  assert.deepEqual(shortcutAction(key("j"), null).action, { type: "jobs" });
});

test("shortcuts never fire while typing or with modifiers", () => {
  assert.equal(isTypingTarget({ tagName: "TEXTAREA" }), true);
  assert.equal(isTypingTarget({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(shortcutAction(key("c", { target: { tagName: "INPUT" } }), null).action, null);
  assert.equal(shortcutAction(key("c", { metaKey: true }), null).action, null);
});

test("host alerts flag full disks, hot GPUs and memory pressure, and escalate once", () => {
  assert.deepEqual(hostAlerts(null), []);
  const calm = { disk: { percent: 50 }, gpu: [{ name: "4090", temperatureC: 60 }], memory: { percent: 40 } };
  assert.deepEqual(hostAlerts(calm), []);
  const hot = hostAlerts({ disk: { percent: 92, mount: "/" }, gpu: [{ name: "4090", temperatureC: 84 }], memory: { percent: 96 } });
  assert.deepEqual(hot.map((alert) => [alert.id, alert.level]), [["disk", "warning"], ["gpu-temp-0", "warning"], ["memory", "warning"]]);
  assert.equal(raisedAlerts(null, hot).length, 3);
  assert.deepEqual(raisedAlerts(hot, hot), []);
  const hotter = hostAlerts({ disk: { percent: 92 }, gpu: [{ temperatureC: 91 }], memory: { percent: 10 } });
  assert.deepEqual(raisedAlerts(hot, hotter).map((alert) => alert.id), ["gpu-temp-0"]);
});

test("sparklines scale to a fixed range and break at gaps", () => {
  assert.equal(sparklinePath([5]), "");
  assert.equal(sparklinePath([0, 100], { width: 10, height: 10 }), "M0.0,10.0L10.0,0.0");
  assert.equal(sparklinePath([50, null, 50], { width: 10, height: 10 }), "M0.0,5.0M10.0,5.0");
  assert.equal(sparklinePath([200, -5], { width: 10, height: 10 }), "M0.0,0.0L10.0,10.0");
  assert.deepEqual(appendSample([1, 2, 3], 4, 3), [2, 3, 4]);
});

test("first run tracks engine, download, configuration and a verified reply", () => {
  const steps = setupSteps("launch");
  assert.deepEqual(steps.map((step) => step.done), [true, true, false, false]);
  assert.equal(steps.find((step) => step.current).id, "launch");
  assert.equal(steps.at(-1).id, "verify");
});

test("refresh rate cycles through allowed values and ignores bad storage", () => {
  const values = new Map();
  const storage = { getItem: (name) => values.get(name) ?? null, setItem: (name, value) => values.set(name, value) };
  assert.equal(readRefreshRate(storage), 1);
  writeRefreshRate(storage, nextRefreshRate(1));
  assert.equal(readRefreshRate(storage), 2);
  values.set("orbit-refresh-seconds", "7");
  assert.equal(readRefreshRate(storage), 1);
  assert.equal(nextRefreshRate(10), 1);
});
