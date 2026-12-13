import assert from "node:assert/strict";
import test from "node:test";
import { scoreBenchmarkResponse } from "../agent/benchmark-scoring.mjs";

test("scores benchmark answers with deterministic exact rules", () => {
  assert.deepEqual(scoreBenchmarkResponse({ scoring: { type: "choice", answer: "C" } }, "Answer: C"), { score: 100, detail: "Selected C; expected C" });
  assert.equal(scoreBenchmarkResponse({ scoring: { type: "choice", answer: "C" } }, "Answer: B").score, 0);

  const constraints = { scoring: { type: "constraints", checks: [{ type: "lowercase" }, { type: "bullet_count", value: 2 }] } };
  assert.deepEqual(scoreBenchmarkResponse(constraints, "* first\n* second"), { score: 100, detail: "2/2 deterministic constraints passed" });
  assert.equal(scoreBenchmarkResponse(constraints, "* First\n* second").score, 50);
});
