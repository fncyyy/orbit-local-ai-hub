import test from "node:test";
import assert from "node:assert/strict";
import { servicePresets } from "../app/service-presets.mjs";
import { parseLaunchArguments } from "../agent/launch-arguments.mjs";

test("local AI uses setup and other presets produce direct commands with matching ports", () => {
  const { local, ollama, fastapi, vite, custom } = servicePresets;
  assert.equal(local.command, undefined);
  assert.equal(ollama.port, 11434);
  assert.deepEqual(parseLaunchArguments(ollama.command()), ["ollama", "serve"]);
  assert.equal(custom.command(), "");
  for (const preset of [fastapi, vite]) {
    assert.ok(preset.project);
    for (const port of [preset.port, 9876]) {
      const args = parseLaunchArguments(preset.command(port));
      assert.equal(args[args.indexOf("--host") + 1], "127.0.0.1");
      assert.equal(args[args.indexOf("--port") + 1], String(port));
    }
  }
});
