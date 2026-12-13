import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

// Exercise the component's actual selection block with React's render-phase
// state updates, without mounting its polling effects or contacting a backend.
const source = await readFile(new URL("../app/workspace-pages.tsx", import.meta.url), "utf8");
const ast = ts.createSourceFile("workspace-pages.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const inference = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "Inference");
const declares = (node, name) => ts.isVariableStatement(node) && node.declarationList.declarations.some((declaration) => declaration.name.getText(ast).includes(name));
const start = inference.body.statements.find((node) => declares(node, "stackId"));
const end = inference.body.statements.find((node) => declares(node, "serviceId"));
const selectionCode = source.slice(start.getStart(ast), end.end);
const { outputText } = ts.transpileModule(`function selection(inferenceService) {
  ${selectionCode}
  return { serviceId, setStackId };
}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
const selection = runInNewContext(`${outputText}\nselection`, { useState });

function renderSequence(initialId, actions) {
  function Harness() {
    const [id, setId] = useState(initialId);
    const [step, setStep] = useState(0);
    const { serviceId, setStackId } = selection(id === undefined ? undefined : { id });
    if (step < actions.length) {
      const action = actions[step];
      if ("service" in action) setId(action.service);
      else setStackId(action.stack);
      setStep(step + 1);
    }
    return createElement("span", null, serviceId);
  }
  return renderToStaticMarkup(createElement(Harness));
}

test("selected stack survives refreshes with the same inference service id", () => {
  assert.equal(renderSequence("primary", [{ stack: "secondary" }, { service: "primary" }]), "<span>secondary</span>");
});

test("changing inference service resets the selected stack before committing", () => {
  assert.equal(renderSequence("primary", [{ stack: "secondary" }, { service: "other" }]), "<span>other</span>");
});

test("losing inference service resets to the fallback and does not resurrect a prior selection", () => {
  assert.equal(renderSequence("primary", [{ stack: "secondary" }, { service: undefined }]), "<span>llama-cpp</span>");
  assert.equal(renderSequence("primary", [{ stack: "secondary" }, { service: undefined }, { service: "primary" }]), "<span>primary</span>");
});

test("a new selection can be made after the inference service changes", () => {
  assert.equal(renderSequence("primary", [{ stack: "secondary" }, { service: "other" }, { stack: "new-stack" }]), "<span>new-stack</span>");
});
