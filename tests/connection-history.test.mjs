import assert from "node:assert/strict";
import test from "node:test";
import { readConnectionHistory, recordConnectionObservation } from "../app/connection-history.mjs";

test("browser connection history persists failed/recovered transitions without polling duplicates", () => {
  let saved = null, sequence = 0;
  const storage = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
  const observe = (connected) => recordConnectionObservation(connected, storage, () => "2026-09-15T12:00:00.000Z", () => String(sequence++));
  assert.deepEqual(observe(true), []);
  assert.equal(observe(false).length, 1);
  assert.equal(observe(false).length, 1);
  assert.equal(readConnectionHistory(storage)[0].connected, false);
  assert.equal(observe(true).length, 2);
  assert.equal(observe(true).length, 2);
  for (let i = 0; i < 100; i++) observe(i % 2 === 1);
  assert.equal(readConnectionHistory(storage).length, 50);
});

test("malformed browser history is ignored and unavailable storage does not break observation", () => {
  assert.deepEqual(readConnectionHistory({ getItem: () => '[null,{"id":"x","connected":false,"at":"bad"}]' }), []);
  const blocked = { getItem: () => { throw Error("blocked"); }, setItem: () => { throw Error("blocked"); } };
  assert.doesNotThrow(() => recordConnectionObservation(false, blocked));
});

test("HTTP origins can record connection changes when randomUUID is unavailable", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");
  Object.defineProperty(globalThis.crypto, "randomUUID", { value: undefined, configurable: true });
  try {
    const events = recordConnectionObservation(false, { getItem: () => "[]", setItem() {} });
    assert.match(events[0].id, /^\d+-\d+-\d+-\d+$/);
  } finally {
    if (original) Object.defineProperty(globalThis.crypto, "randomUUID", original);
    else delete globalThis.crypto.randomUUID;
  }
});
