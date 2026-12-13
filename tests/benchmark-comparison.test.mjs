import assert from "node:assert/strict";
import test from "node:test";
import { compareBenchmarkRuns } from "../app/benchmark-comparison.mjs";

const answer = (prompt, score, extra = {}) => ({ testId: prompt, prompt, score, durationMs: 100, ...extra });
const run = (results, extra = {}) => ({ suiteId: "suite", status: "completed", results, ...extra });
test("pairs exact prompts despite order; excludes missing scores, not zero", () => {
  const result = compareBenchmarkRuns(run([answer("one", 0), answer("two", null)]), run([answer("two", 100), answer("one", 80)]));
  assert.equal(result.pairedCount, 2); assert.equal(result.scoredCount, 1); assert.equal(result.scoreDelta, 80);
  assert.equal(result.rows[0].right.prompt, "one");
});
test("changed prompts and omitted recordings never compare as matching answers", () => {
  const result = compareBenchmarkRuns(run([answer("old", 0), answer("", 0, { captureOmitted: true })]), run([answer("new", 100, { testId: "old" }), answer("", 100, { captureOmitted: true })]));
  assert.equal(result.pairedCount, 0); assert.equal(result.scoreDelta, null); assert.equal(result.rows.length, 4);
});
test("warns about different suite rules, settings, and incomplete runs", () => {
  const result = compareBenchmarkRuns(run([], { suiteSnapshot: { tests: [1] }, generationPlan: [1], modelSnapshot: { launch: { context: 4096 } } }), run([], { status: "failed", suiteSnapshot: { tests: [2] }, generationPlan: [2], modelSnapshot: { launch: { context: 8192 } } }));
  assert.equal(result.warnings.filter((item) => /differ|incomplete/.test(item)).length, 4);
});
