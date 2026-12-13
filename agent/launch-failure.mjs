const gpuMemoryFailure =
  /(?:cudaMalloc failed|hipMalloc|CUDA|GPU|Metal|Vulkan|device).*out of (?:device )?memory|unable to allocate (?:CUDA|GPU|Metal|Vulkan)|failed to fit params to free device memory|VK_ERROR_OUT_OF_DEVICE_MEMORY|failed to allocate (?:the )?(?:compute|buffer|backend|KV)|insufficient (?:VRAM|GPU memory)/i;

export function outOfMemory(message) {
  return gpuMemoryFailure.test(message) || /\bout of memory\b/i.test(message);
}

export function summarizeLaunchFailure(logs, fallback = "llama.cpp exited while loading") {
  const messages = Array.isArray(logs) ? logs.map((entry) => String(entry?.message ?? entry)).join("\n") : "";
  if (outOfMemory(messages)) {
    return "GPU out of memory while loading the model. Reduce GPU layers or use a smaller quantization, then try again.";
  }
  if (/address already in use|failed to bind/i.test(messages)) return "The model port is occupied by another process.";
  if (/invalid magic|invalid GGUF|GGUF.*unexpected end|file too small|corrupt(?:ed)? model/i.test(messages))
    return "The model file is damaged. Repair the installation or download the model again.";
  return fallback || "llama.cpp exited while loading";
}
