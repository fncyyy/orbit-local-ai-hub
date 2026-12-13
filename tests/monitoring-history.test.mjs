import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { downsampleHistory, MINUTE } from "../agent/telemetry-history.mjs";

const source = (await readFile(new URL("../app/resource-history.tsx", import.meta.url), "utf8")).replace('import "./host-monitoring.css";', "");
let compiled = ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
for (const name of ["react", "react/jsx-runtime"]) compiled = compiled.replaceAll(`"${name}"`, JSON.stringify(import.meta.resolve(name)));
compiled = compiled.replaceAll('"./sparkline.mjs"', JSON.stringify(new URL("../app/sparkline.mjs", import.meta.url).href));
compiled = compiled.replaceAll('"./orbit-api"', '"data:text/javascript,export const orbitRequest=null,startPolling=null"');
const { HistoryReadings } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);
const now = 120 * MINUTE;
const current = downsampleHistory([{ at: now, values: { cpuPercent: 0, memoryPercent: 70.5 } }], "1h", now);

test("failed health history leaves resource charts visible without inventing a zero event count", () => {
  const html = renderToStaticMarkup(createElement(HistoryReadings, { current }));
  assert.match(html, /Inspect CPU history/);
  assert.match(html, />0%<\/b>/);
  assert.match(html, />70.5%<\/b>/);
  assert.match(html, /Health event markers are unavailable/);
  assert.doesNotMatch(html, /recorded events|<table|Inspect GPU power history/);
});

test("resource history uses the shared health events and excludes events outside its window", () => {
  const events = [current.start - 1, current.start, current.end - 1, current.end].map((at, i) => ({
    at: new Date(at).toISOString(),
    id: String(i),
    title: "marker-" + i,
  }));
  const html = renderToStaticMarkup(createElement(HistoryReadings, { current, events }));
  assert.match(html, /2 recorded events in this range/);
  assert.match(html, /marker-1/);
  assert.match(html, /marker-2/);
  assert.doesNotMatch(html, /marker-[03]/);
});
