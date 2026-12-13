import assert from "node:assert/strict";
import test from "node:test";
import { parseJournalLine } from "../agent/journal-lines.mjs";
test("journal timestamps support current Ubuntu colon offsets and older short-iso output", () => {
  for (const offset of ["+0200", "+02:00"]) {
    const parsed = parseJournalLine(`2026-09-15T21:32:03${offset} orbit-host server[1]: loading model`);
    assert.equal(parsed.at, "2026-09-15T19:32:03.000Z");
    assert.equal(parsed.message, "orbit-host server[1]: loading model");
  }
  assert.equal(parseJournalLine("-- No entries --").at, null);
});
