const PARALLEL = new Set(["--parallel", "-np"]);
const EMBEDDINGS = new Set(["--embedding", "--embeddings"]);

export function launchCapabilities(value) {
  let slots = 1;
  let embeddings = false;
  for (let index = 0; index < (value?.args ?? []).length; index++) {
    const [flag, inline] = value.args[index].split(/=(.*)/s);
    if (PARALLEL.has(flag)) {
      const count = Number(inline ?? value.args[++index]);
      slots = Number.isSafeInteger(count) && count > 0 ? count : 1;
    }
    if (EMBEDDINGS.has(flag)) embeddings = inline === undefined || ["true", "1", "on"].includes(inline);
  }
  return { slots, embeddings };
}

// Move legacy Additional arguments into the dedicated form controls on read.
export function stripCapabilityArguments(args = [], { parallel = true, embeddings = true } = {}) {
  const result = [];
  for (let index = 0; index < args.length; index++) {
    const [flag, inline] = args[index].split(/=(.*)/s);
    if (parallel && PARALLEL.has(flag)) {
      if (inline === undefined) index++;
      continue;
    }
    if (!embeddings || !EMBEDDINGS.has(flag)) result.push(args[index]);
  }
  return result;
}

// llama.cpp replaced --mmap/--no-mmap with --load-mode (ggml-org/llama.cpp#28334) and now rejects
// the old flags. Translate them only for an executable whose --help no longer advertises them, so
// older stacks keep receiving exactly what they were configured with.
const LOAD_MODE_FOR = new Map([
  ["--no-mmap", "none"],
  ["--mmap", "mmap"],
]);

export function usesLegacyLoadFlags(args = []) {
  return args.some((argument) => LOAD_MODE_FOR.has(argument));
}

export function adaptLoadFlags(args = [], help = "") {
  if (!usesLegacyLoadFlags(args)) return args;
  const advertises = (flag) => new RegExp(`(?:^|[\\s,])${flag}(?=[\\s,]|$)`, "m").test(help);
  if (!advertises("--load-mode") || args.some((argument) => advertises(argument) && LOAD_MODE_FOR.has(argument))) return args;
  const hasLoadMode = args.some((argument) => argument === "--load-mode" || argument.startsWith("--load-mode="));
  const result = [];
  for (const argument of args) {
    if (!LOAD_MODE_FOR.has(argument)) result.push(argument);
    else if (!hasLoadMode) result.push("--load-mode", LOAD_MODE_FOR.get(argument));
  }
  return result;
}
