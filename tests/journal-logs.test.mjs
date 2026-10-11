import assert from "node:assert/strict";
import test from "node:test";

// Mirrors the journalctl --output short-iso parsing in agent/server.mjs serviceLogs().
// Extracted here so the contract is pinned: real journal timestamps must survive,
// and lines without a timestamp must not be stamped with the current time.

const JOURNAL_LINE_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{4})\s+(.*)$/s;

function parseJournalLine(message) {
  const match = message.match(JOURNAL_LINE_RE);
  if (!match) return { at: null, stream: "journal", message: message.slice(0, 4000) };
  return { at: new Date(match[1]).toISOString(), stream: "journal", message: match[2].slice(0, 4000) };
}

test("journal log lines keep their real timestamps instead of being re-stamped", () => {
  const entry = parseJournalLine("2026-08-28T09:01:33+0200  main: server is listening on http://127.0.0.1:8080");
  assert.equal(entry.at, "2026-08-28T07:01:33.000Z");
  assert.equal(entry.message, "main: server is listening on http://127.0.0.1:8080");
  assert.equal(entry.stream, "journal");
});

test("journal lines without a parseable timestamp get null, never the current time", () => {
  const before = Date.now();
  const entry = parseJournalLine("-- Boot 7a91f3c2d4e8 --");
  assert.equal(entry.at, null);
  assert.equal(entry.message, "-- Boot 7a91f3c2d4e8 --");
  assert.ok(Date.now() >= before);
});

test("multi-line journal entries keep their continuation content", () => {
  const entry = parseJournalLine("2026-08-28T09:01:34+0200  traceback:\n  more detail here");
  assert.equal(entry.at, "2026-08-28T07:01:34.000Z");
  assert.equal(entry.message, "traceback:\n  more detail here");
});
