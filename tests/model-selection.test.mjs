import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("inference initializes from the model selected on the Models page", async () => {
  const source = await readFile(new URL("../app/workspace-pages.tsx", import.meta.url), "utf8");

  assert.match(
    source,
    /useState\(\s*\(\)\s*=>\s*typeof window === "undefined"\s*\?\s*""\s*:\s*\(?window\.localStorage\.getItem\("orbit-selected-model"\)\s*\?\?\s*""\)?,?\s*\)/,
    "Inference must read orbit-selected-model before its first model refresh; initializing empty lets the first model win",
  );
});
