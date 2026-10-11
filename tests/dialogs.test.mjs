import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

test("the app uses in-app dialogs instead of blocking browser prompts", async () => {
  const directory = new URL("../app/", import.meta.url);
  const files = (await readdir(directory)).filter((name) => /\.(tsx|ts|mjs)$/.test(name));
  const offenders = [];
  for (const name of files) {
    const source = await readFile(new URL(name, directory), "utf8");
    if (/window\.(confirm|prompt|alert)\s*\(/.test(source)) offenders.push(name);
  }
  assert.deepEqual(offenders, []);
});
