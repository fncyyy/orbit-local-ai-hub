import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

// Render the actual TSX component without a browser or production backend.
const source = (await readFile(new URL("../app/memory-panel.tsx", import.meta.url), "utf8")).replace('import "./memory-panel.css";', "");
let compiled = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
for (const name of ["react/jsx-runtime", "lucide-react"]) compiled = compiled.replaceAll(`"${name}"`, JSON.stringify(import.meta.resolve(name)));
compiled = compiled.replaceAll('"./memory-plan.mjs"', JSON.stringify(new URL("../app/memory-plan.mjs", import.meta.url).href));
const { MemoryPanel, ModelMetadataFacts } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);
const metadata = { architecture: "llama", blockCount: 32, headCount: 32, headCountKv: 8, keyLength: 128, valueLength: 128, contextLength: 4096, tensorCount: 291, chatTemplate: true };

test("memory panel renders actual configured cache/context and an allocation breakdown", () => {
  const html = renderToStaticMarkup(createElement(MemoryPanel, { model: { sizeBytes: 4 * 1024 ** 3, metadata },
    config: { context: 8192, gpuLayers: -1, extra: "-ctk q8_0 --cache-type-v=q4_0" }, gpuTotalBytes: 8 * 1024 ** 3, onOverview: () => {} }));
  for (const text of ["GPU weights", "GPU KV", "8,192 tokens", "K q8_0 / V q4_0", "Compute overhead allowance", "Estimated total", "Largest context that fits", "exceeds trained context"]) assert.ok(html.includes(text), text);
  const facts = renderToStaticMarkup(createElement(ModelMetadataFacts, { metadata: { ...metadata, headCountKv: [4, 8] } }));
  assert.ok(facts.includes("4 / 8 (per layer)")); assert.ok(facts.includes("Present in GGUF")); assert.ok(facts.includes("291"));
});

test("unsupported model panel retains disk size but declines a total and fitting context", () => {
  const html = renderToStaticMarkup(createElement(MemoryPanel, { model: { sizeBytes: 4 * 1024 ** 3, metadata: { ...metadata, architecture: "deepseek2" } }, config: {}, gpuTotalBytes: 8 * 1024 ** 3, onOverview: () => {} }));
  assert.ok(html.includes("Estimate unavailable:")); assert.ok(html.includes("Model on disk"));
  assert.ok(!html.includes("Estimated total")); assert.ok(!html.includes("Largest context that fits"));
});
