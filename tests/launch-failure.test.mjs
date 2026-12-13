import assert from "node:assert/strict";
import test from "node:test";
import { summarizeLaunchFailure } from "../agent/launch-failure.mjs";

test("turns llama.cpp CUDA allocation failures into useful launch guidance", () => {
  const logs = [
    { message: "llama_model_load_from_file_impl: failed to load model" },
    { message: "ggml_backend_cuda_buffer_type_alloc_buffer: allocating 16002.91 MiB" },
    { message: "cudaMalloc failed: out of memory" },
  ];

  assert.equal(
    summarizeLaunchFailure(logs, "Connection refused"),
    "GPU out of memory while loading the model. Reduce GPU layers or use a smaller quantization, then try again.",
  );
});

test("falls back to the service detail when no known launch error is present", () => {
  assert.equal(summarizeLaunchFailure([{ message: "server stopped" }], "Connection refused"), "Connection refused");
});
