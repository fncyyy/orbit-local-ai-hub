import { freeVram, simplePlan, presets } from "./simple-launch.mjs";
import { httpError } from "./http-error.mjs";

const GiB = 1024 ** 3;

// Keep each revision, byte count and Hugging Face LFS SHA-256 together.
const catalog = [
  {
    id: "qwen2.5-0.5b",
    name: "Qwen2.5 0.5B Instruct",
    description: "Smallest download for quick questions and testing local chat.",
    repo: "Qwen/Qwen2.5-0.5B-Instruct-GGUF",
    revision: "9217f5db79a29953eb74d5343926648285ec7e67",
    filename: "qwen2.5-0.5b-instruct-q4_k_m.gguf",
    sha256: "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db",
    sizeBytes: 491_400_032,
    ramGiB: 0,
    vramGiB: 0,
  },
  {
    id: "qwen2.5-1.5b",
    name: "Qwen2.5 1.5B Instruct",
    description: "Everyday chat, short summaries and rewriting on modest hardware.",
    repo: "Qwen/Qwen2.5-1.5B-Instruct-GGUF",
    revision: "91cad51170dc346986eccefdc2dd33a9da36ead9",
    filename: "qwen2.5-1.5b-instruct-q4_k_m.gguf",
    sha256: "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e",
    sizeBytes: 1_117_320_736,
    ramGiB: 6,
    vramGiB: 2.5,
  },
  {
    id: "qwen3-4b",
    name: "Qwen3 4B Instruct 2507",
    description: "More capable writing, coding and multi-step instructions.",
    repo: "unsloth/Qwen3-4B-Instruct-2507-GGUF",
    revision: "a06e946bb6b655725eafa393f4a9745d460374c9",
    filename: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf",
    sha256: "3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597",
    sizeBytes: 2_497_281_120,
    ramGiB: 12,
    vramGiB: 5,
  },
];

export function starterModels(system = {}) {
  const ram = system.memory?.totalBytes ?? 0;
  const vram = freeVram(system);
  const pick = catalog.findLast(({ ramGiB, vramGiB }) => ram >= ramGiB * GiB || vram >= vramGiB * GiB);
  return catalog.map((model) => ({
    ...model,
    url: `https://huggingface.co/${model.repo}/resolve/${model.revision}/${model.filename}`,
    recommended: model === pick,
  }));
}

export function automaticLaunch(options) {
  return simplePlan(options).config;
}

export function simpleOptions({ preference, usage, cache, context }) {
  if (preference !== undefined && (typeof preference !== "string" || !Object.hasOwn(presets, preference)))
    throw httpError(400, "Choose a context preset.");
  if (usage !== undefined && !["shared", "dedicated"].includes(usage)) throw httpError(400, "Choose how you use this computer.");
  if (cache !== undefined && !["q8_0", "f16"].includes(cache)) throw httpError(400, "Choose an 8-bit or 16-bit cache.");
  if (context !== undefined && (!Number.isInteger(context) || context < 512 || context > 1048576))
    throw httpError(400, "Context must be a whole number between 512 and 1,048,576.");
  return { preference, usage, cache, context };
}
