import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { createStore } from "../agent/store.mjs";
import { createModelDownloads } from "../agent/model-downloads.mjs";

// Public 1.19 MB fixture published by ggml-org. Run outside the user's library.
// Expected hash source: https://huggingface.co/ggml-org/tiny-llamas/blob/main/stories260K.gguf
const root = await mkdtemp(join(tmpdir(), "orbit-live-download-"));
const store = createStore(join(root, "state.json"));
const manager = createModelDownloads({ store, requireRoot: async () => root });
const job = await manager.add({ root, filename: "stories260K.gguf", url: "https://huggingface.co/ggml-org/tiny-llamas/resolve/main/stories260K.gguf", sha256: "047bf46455a544931cff6fef14d7910154c56afbc23ab1c5e56a72e69912c04b" });
console.log("Download verification directory:", root);
for (let i = 0; i < 90; i++) {
  const current = (await store.load()).downloadJobs.find((item) => item.id === job.id);
  if (["completed", "failed"].includes(current.status)) {
    assert.equal(current.status, "completed", current.error);
    assert.equal(current.checksumVerified, true);
    assert.equal((await readFile(join(root, current.filename))).subarray(0, 4).toString(), "GGUF");
    console.log(JSON.stringify({ status: current.status, bytes: current.bytes, sha256: current.sha256, checksumVerified: true }));
    process.exit(0);
  }
  if (i % 10 === 0) console.log(current.status, current.bytes);
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
await manager.cancel(job.id);
throw new Error("Verification exceeded 90 seconds; cancelled the fixture transfer");
