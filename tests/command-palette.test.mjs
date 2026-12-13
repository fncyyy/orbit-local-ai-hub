import assert from "node:assert/strict";
import test from "node:test";
import { isPaletteShortcut, rankCommands, scoreCommand } from "../app/command-palette.mjs";

const commands = [
  { id: "overview", group: "Go to", label: "Session overview" },
  { id: "settings", group: "Go to", label: "Settings" },
  { id: "start", group: "Model server", label: "Start server" },
  { id: "restart", group: "Model server", label: "Restart server" },
  { id: "theme", group: "Preferences", label: "Toggle dark mode", keywords: "theme light" },
];

test("empty query keeps the authored order", () => {
  assert.deepEqual(rankCommands(commands, "  ").map((item) => item.id), commands.map((item) => item.id));
});

test("subsequence matching filters and ranks word-start matches first", () => {
  assert.equal(scoreCommand("Settings", "xyz"), null);
  assert.deepEqual(rankCommands(commands, "start").map((item) => item.id).slice(0, 2), ["start", "restart"]);
  assert.equal(rankCommands(commands, "set")[0].id, "settings");
});

test("keywords and group names are searchable", () => {
  assert.equal(rankCommands(commands, "theme")[0].id, "theme");
  assert.ok(rankCommands(commands, "model server").every((item) => item.group === "Model server"));
});

test("cmd/ctrl+K opens the palette but modified variants do not", () => {
  assert.equal(isPaletteShortcut({ metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, key: "k" }), true);
  assert.equal(isPaletteShortcut({ metaKey: false, ctrlKey: true, altKey: false, shiftKey: false, key: "K" }), true);
  assert.equal(isPaletteShortcut({ metaKey: true, ctrlKey: false, altKey: false, shiftKey: true, key: "k" }), false);
  assert.equal(isPaletteShortcut({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, key: "k" }), false);
});
