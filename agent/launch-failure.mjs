const gpuMemoryFailure =
  /cudaMalloc failed:\s*out of memory|unable to allocate CUDA|failed to fit params to free device memory/i;

export function summarizeLaunchFailure(logs, fallback = "llama.cpp exited while loading") {
  const messages = Array.isArray(logs) ? logs.map((entry) => String(entry?.message ?? entry)).join("\n") : "";
  if (gpuMemoryFailure.test(messages)) {
    return "GPU out of memory while loading the model. Reduce GPU layers or use a smaller quantization, then try again.";
  }
  return fallback || "llama.cpp exited while loading";
}
