import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

const require = createRequire(import.meta.url);
const micromatch = require("micromatch");
const nestedRequire = createRequire(require.resolve("micromatch"));
const braces = nestedRequire("braces");
const depthError = { name: "SyntaxError", code: "ERR_BRACE_DEPTH" };

test("the actual glob dependency rejects deep braces, parentheses and mixed containers without a stack overflow", () => {
  assert.equal(
    realpathSync(nestedRequire.resolve("braces")),
    fileURLToPath(new URL("../vendor/braces/index.js", import.meta.url)),
  );
  const patterns = [
    "{".repeat(4000) + "a,b" + "}".repeat(4000),
    "(".repeat(4000) + "a" + ")".repeat(4000),
    "{(".repeat(1000) + "a,b" + ")}".repeat(1000),
  ];
  for (const pattern of patterns) {
    for (const method of ["parse", "compile", "expand", "stringify"]) {
      assert.throws(() => braces[method](pattern), depthError);
    }
    assert.throws(() => braces(pattern, { expand: true, maxDepth: Infinity }), depthError);
    // Micromatch returns brace-free patterns unchanged, without a walker.
    if (pattern.includes("{")) assert.throws(() => micromatch.braceExpand(pattern), depthError);
  }
});

test("direct AST and lib entry points cannot bypass the parser limit or hang on cycles", () => {
  let ast = { type: "text", value: "ok" };
  for (let i = 0; i < 4000; i++) ast = { type: "root", nodes: [ast] };
  for (const method of ["compile", "expand", "stringify"]) {
    assert.throws(() => braces[method](ast), depthError);
    const walker = nestedRequire(`braces/lib/${method}`);
    assert.throws(() => walker(ast), depthError);
    const cycle = { type: "root", nodes: [] };
    cycle.nodes.push(cycle);
    assert.throws(() => walker(cycle), /cycle/);
    const parentCycle = { type: "root", nodes: [] };
    parentCycle.parent = parentCycle;
    assert.throws(() => walker(parentCycle), /parent cycle/);
    let nestedValue = ["ok"];
    for (let i = 0; i < 20000; i++) nestedValue = [nestedValue];
    assert.throws(
      () => walker({ type: "root", nodes: [{ type: "text", value: nestedValue }] }),
      /value to be a string/,
    );
    const valueCycle = [];
    valueCycle.push(valueCycle);
    assert.throws(() => walker({ type: "root", nodes: [{ type: "text", value: valueCycle }] }), /value to be a string/);
  }
});

test("normal ranges, nesting, escapes, invalid braces, glob parsing and shared AST leaves remain compatible", () => {
  assert.deepEqual(braces.expand("src/{app,agent}/file{1..2}.js"), [
    "src/app/file1.js",
    "src/app/file2.js",
    "src/agent/file1.js",
    "src/agent/file2.js",
  ]);
  assert.deepEqual(braces.expand("{a,{b,c}}"), ["a", "b", "c"]);
  assert.deepEqual(braces.expand("file{01..03}.js"), ["file01.js", "file02.js", "file03.js"]);
  assert.deepEqual(braces.expand("x\\{a,b\\}"), ["x{a,b}"]);
  assert.equal(braces.stringify(braces.parse("a/{b,c}/d")), "a/{b,c}/d");
  assert.equal(braces.compile("a/{b,c}/d"), "a/(b|c)/d");
  assert.deepEqual(micromatch(["app/a.js", "agent/b.mjs", "docs/c.md"], "{app,agent}/*.{js,mjs}"), [
    "app/a.js",
    "agent/b.mjs",
  ]);
  assert.deepEqual(braces.expand("{a,b"), ["{a,b"]);
  const shared = { type: "text", value: "x" };
  assert.equal(braces.compile({ type: "root", nodes: [shared, shared] }), "xx");
  assert.throws(() => braces.expand("{1..100000}"), /range limit/);
});
