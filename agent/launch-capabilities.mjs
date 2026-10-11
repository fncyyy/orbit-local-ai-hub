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
